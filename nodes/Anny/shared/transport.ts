import type {
	IExecuteFunctions,
	IHookFunctions,
	ILoadOptionsFunctions,
	IDataObject,
	IHttpRequestOptions,
	IHttpRequestMethods,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

export function getBaseUrl(region: string): string {
	switch (region) {
		case 'eu':
			return 'https://b.anny.eu';
		case 'staging':
			return 'https://b.staging.anny.co';
		case 'local':
			return 'https://anny.test';
		case 'co':
		default:
			return 'https://b.anny.co';
	}
}

type AnnyContext = IHookFunctions | IExecuteFunctions | ILoadOptionsFunctions;

interface ApiErrorBody {
	error?: string;
	title?: string;
	message?: string;
	errors?: Array<{ status?: string; title?: string; detail?: string }>;
}

interface RawRequestError {
	statusCode?: number;
	httpCode?: string | null;
	response?: { status?: number; body?: unknown; data?: unknown };
	cause?: RawRequestError;
	context?: { data?: unknown };
}

/** NodeApiError, also when n8n loads its own copy of n8n-workflow (so `instanceof` can fail). */
export function isNodeApiError(error: unknown): error is NodeApiError {
	return (
		error instanceof NodeApiError ||
		(typeof error === 'object' && error !== null && 'httpCode' in error && 'node' in error)
	);
}

/** HTTP status of an error from annyApiRequest, as a string (e.g. '404'), if there is one. */
export function getHttpCode(error: unknown): string | undefined {
	const code = (error as RawRequestError | undefined)?.httpCode;
	return code ? String(code) : undefined;
}

/** "[422] Invalid: The email has already been taken." from anny's error bodies, if one is found. */
function formatApiErrorMessage(error: unknown): string | undefined {
	const err = (error ?? {}) as RawRequestError;
	const candidates = [
		err.response?.body,
		err.response?.data,
		err.cause?.response?.body,
		err.cause?.response?.data,
		err.context?.data,
	];
	const body = candidates.find((c) => c && typeof c === 'object') as ApiErrorBody | undefined;
	if (!body) return undefined;

	const status =
		err.statusCode ?? err.response?.status ?? err.cause?.statusCode ?? err.cause?.response?.status ?? err.httpCode ?? '';
	if (Array.isArray(body.errors) && body.errors.length > 0) {
		return body.errors
			.map((e) => `[${e.status || status}] ${[e.title, e.detail].filter(Boolean).join(': ')}`)
			.join('; ');
	}
	if (body.error) return `[${status}] ${body.error}`;
	if (body.title && body.message) return `[${status}] ${body.title}: ${body.message}`;
	return undefined;
}

export interface AnnyRequestOptions {
	/** Item whose parameters (e.g. Organization) apply; execute functions only. Default 0. */
	itemIndex?: number;
	/** Send the body as JSON:API (`application/vnd.api+json`). Default true. */
	jsonApiBody?: boolean;
	/** Ask for a JSON:API response instead of anny's flat JSON. Default false. */
	acceptJsonApi?: boolean;
	/** Add the node's Organization as `o`. Default true. */
	withOrganization?: boolean;
}

/** Reads a node parameter in any context: execute functions take an item index, hooks and load options don't. */
function getParameter(context: AnnyContext, name: string, fallback: unknown, itemIndex = 0): unknown {
	if ('getInputData' in context) {
		return context.getNodeParameter(name, itemIndex, fallback);
	}
	return context.getNodeParameter(name, fallback);
}

export async function annyApiRequest(
	this: AnnyContext,
	method: IHttpRequestMethods | string,
	resource: string,
	qs: IDataObject = {},
	body?: IDataObject,
	{ itemIndex = 0, jsonApiBody = true, acceptJsonApi = false, withOrganization = true }: AnnyRequestOptions = {},
): Promise<IDataObject> {
	// Determine which authentication method is being used
	const authType = getParameter(this, 'authentication', 'oAuth2') as string;
	const credentialType = authType === 'accessToken' ? 'annyAccessTokenApi' : 'annyOAuth2Api';

	const credentials = await this.getCredentials(credentialType);
	const region = (credentials.region as string) || 'co';
	const baseUrl = getBaseUrl(region);

	// The organization to act in; without it anny uses the account's active organization
	const query: IDataObject = { ...qs };
	if (withOrganization) {
		const organizationId = getParameter(this, 'organizationId', '', itemIndex);
		if (organizationId !== '' && organizationId !== undefined && organizationId !== null) {
			query.o = String(organizationId);
		}
	}

	// Use application/vnd.api+json for JSON:API requests, application/json for simple requests
	const contentType = jsonApiBody ? 'application/vnd.api+json' : 'application/json';
	const acceptType = acceptJsonApi ? 'application/vnd.api+json' : 'application/json';

	const options: IHttpRequestOptions = {
		method: method as IHttpRequestMethods,
		url: `${baseUrl}${resource}`,
		qs: query,
		headers: {
			Accept: acceptType,
			'Content-Type': contentType,
		},
		json: true,
	};

	if (body && Object.keys(body).length > 0) {
		options.body = body;
	}

	try {
		return await this.helpers.httpRequestWithAuthentication.call(
			this,
			credentialType,
			options,
		);
	} catch (error) {
		const message = formatApiErrorMessage(error);
		// n8n usually hands back a NodeApiError already; re-wrapping would return it unchanged
		if (isNodeApiError(error)) {
			const nodeApiError = error;
			if (message) nodeApiError.message = message;
			throw nodeApiError;
		}
		// NodeApiError keeps the HTTP status (error.httpCode), e.g. for 404 checks in the trigger
		throw new NodeApiError(this.getNode(), error as JsonObject, message ? { message } : {});
	}
}

/**
 * Fetches a collection page by page and returns the records, stopping at `limit` when one is given.
 * anny's flat JSON lists are bare arrays without paging meta, so this reads until an empty page,
 * which also holds when an endpoint caps the page size below the one asked for.
 */
export async function annyApiRequestAllItems(
	this: AnnyContext,
	resource: string,
	qs: IDataObject = {},
	{ limit, pageSize = 30, ...options }: AnnyRequestOptions & { limit?: number; pageSize?: number } = {},
): Promise<IDataObject[]> {
	const records: IDataObject[] = [];
	let previousFirstId: unknown;

	for (let page = 1; ; page++) {
		const response = await annyApiRequest.call(
			this,
			'GET',
			resource,
			{ ...qs, 'page[size]': pageSize, 'page[number]': page },
			undefined,
			options,
		);
		const data = Array.isArray(response) ? response : response.data;
		const pageRecords = (Array.isArray(data) ? data : []) as IDataObject[];

		// An empty page ends the list; the same first record again means the endpoint ignores paging
		if (pageRecords.length === 0 || (page > 1 && pageRecords[0]?.id === previousFirstId)) {
			return records;
		}
		previousFirstId = pageRecords[0]?.id;
		records.push(...pageRecords);

		if (limit !== undefined && records.length >= limit) {
			return records.slice(0, limit);
		}
	}
}

/**
 * Returns the record(s) of a response. anny's flat JSON is returned as is; a JSON:API document
 * (`{ data: … }`, no top-level `id`) is unwrapped and its resource objects flattened to
 * `{ id, ...attributes }`.
 */
export function unwrapResponse(response: IDataObject | IDataObject[]): IDataObject | IDataObject[] {
	const isDocument = !Array.isArray(response) && 'data' in response && !('id' in response);
	const data = isDocument ? (response.data as IDataObject | IDataObject[]) : response;
	const flatten = (record: IDataObject): IDataObject => {
		const attributes = record?.attributes as IDataObject | undefined;
		return attributes && typeof attributes === 'object' ? { id: record.id, ...attributes } : record;
	};
	return Array.isArray(data) ? data.map(flatten) : flatten(data);
}
