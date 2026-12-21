import type {
	IHookFunctions,
	IWebhookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookResponseData,
	IDataObject,
	JsonObject,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeApiError } from 'n8n-workflow';
import { createHmac, timingSafeEqual } from 'crypto';
import { getOrganizations } from './loadOptions/getOrganizations';
import { organizationField } from './shared/descriptions';
import { annyApiRequest, getHttpCode, isNodeApiError, unwrapResponse } from './shared/transport';

/** True when `signature` is the HMAC-SHA256 (hex) of the raw body with the subscription's signing key. */
function isValidSignature(rawBody: Buffer, signature: unknown, signingKey: string): boolean {
	if (typeof signature !== 'string') {
		return false;
	}
	const expected = Buffer.from(createHmac('sha256', signingKey).update(rawBody).digest('hex'));
	const received = Buffer.from(signature);
	return expected.length === received.length && timingSafeEqual(expected, received);
}

export class AnnyTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'anny Trigger',
		name: 'annyTrigger',
		// eslint-disable-next-line @n8n/community-nodes/icon-prefer-themed-variants -- the anny Butterfly is the same mark on light and dark and passes icon-contrast on both
		icon: 'file:../../icons/anny.svg',
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when anny events occur',
		defaults: {
			name: 'anny Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'annyOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['oAuth2'],
					},
				},
			},
			{
				name: 'annyAccessTokenApi',
				required: true,
				displayOptions: {
					show: {
						authentication: ['accessToken'],
					},
				},
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			// Authentication type selector
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{
						name: 'OAuth2',
						value: 'oAuth2',
					},
					{
						name: 'Access Token',
						value: 'accessToken',
					},
				],
				default: 'oAuth2',
			},
			{
				...organizationField,
				description:
					'The anny organization whose events start the workflow. Leave empty to use the organization that is active for your account in anny when the workflow is activated. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				default: [],
				description: 'The events to listen to',
				options: [
					{
						name: 'Booking Canceled',
						value: 'bookings.canceled',
					},
					{
						name: 'Booking Checked In',
						value: 'bookings.checked-in',
					},
					{
						name: 'Booking Checked Out',
						value: 'bookings.checked-out',
					},
					{
						name: 'Booking Confirmed',
						value: 'bookings.confirmed',
					},
					{
						name: 'Booking Created',
						value: 'bookings.created',
					},
					{
						name: 'Booking Deleted',
						value: 'bookings.deleted',
					},
					{
						name: 'Booking Ended',
						value: 'bookings.ended',
					},
					{
						name: 'Booking Started',
						value: 'bookings.started',
					},
					{
						name: 'Booking Updated',
						value: 'bookings.updated',
					},
					{
						name: 'Customer Created',
						value: 'customers.created',
					},
					{
						name: 'Customer Deleted',
						value: 'customers.deleted',
					},
					{
						name: 'Customer Updated',
						value: 'customers.updated',
					},
					{
						name: 'Invoice Created',
						value: 'invoices.created',
					},
					{
						name: 'Invoice Deleted',
						value: 'invoices.deleted',
					},
					{
						name: 'Invoice Finalized',
						value: 'invoices.finalised',
					},
					{
						name: 'Invoice Updated',
						value: 'invoices.updated',
					},
					{
						name: 'Order Created',
						value: 'orders.created',
					},
					{
						name: 'Order Deleted',
						value: 'orders.deleted',
					},
					{
						name: 'Order Updated',
						value: 'orders.updated',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: {
			getOrganizations,
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const staticData = this.getWorkflowStaticData('node');
				if (staticData.webhookId) {
					try {
						const response = await annyApiRequest.call(
							this,
							'GET',
							`/api/v1/webhook-subscriptions/${staticData.webhookId}`,
						);
						// Subscriptions created before signatures were checked: keep the key from now on
						const subscription = unwrapResponse(response) as IDataObject;
						if (!staticData.signingKey && subscription.signing_key) {
							staticData.signingKey = subscription.signing_key;
						}
						return true;
					} catch (error) {
						// Only a 404 means the subscription is gone; on other errors (5xx, auth)
						// recreating it would leave the old one firing and run the workflow twice
						if (getHttpCode(error) === '404') {
							delete staticData.webhookId;
							delete staticData.signingKey;
							return false;
						}
						const nodeError = isNodeApiError(error)
							? error
							: new NodeApiError(this.getNode(), error as JsonObject);
						throw nodeError;
					}
				}
				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const webhookUrl = this.getNodeWebhookUrl('default');
				const events = this.getNodeParameter('events') as string[];
				const workflowId = this.getWorkflow().id;

				const body: IDataObject = {
					data: {
						type: 'webhook-subscriptions',
						attributes: {
							url: webhookUrl,
							name: `n8n Trigger - Workflow ${workflowId}`,
							events: events,
						},
					},
				};

				try {
					const response = await annyApiRequest.call(
						this,
						'POST',
						'/api/v1/webhook-subscriptions',
						{},
						body,
					);

					const subscription = unwrapResponse(response) as IDataObject;
					const webhookId = subscription.id as string | undefined;

					if (!webhookId) {
						throw new NodeApiError(this.getNode(), {
							message: 'No webhook ID returned from anny API',
							description: `Response structure: ${JSON.stringify(response)}`,
						});
					}

					const staticData = this.getWorkflowStaticData('node');
					staticData.webhookId = webhookId;
					staticData.signingKey = subscription.signing_key;

					return true;
				} catch (error) {
					const nodeError = isNodeApiError(error)
						? error
						: new NodeApiError(this.getNode(), error as JsonObject);
					nodeError.message = `Failed to create anny webhook: ${nodeError.message}`;
					throw nodeError;
				}
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const staticData = this.getWorkflowStaticData('node');
				const webhookId = staticData.webhookId as string;

				if (!webhookId) {
					return true;
				}

				try {
					await annyApiRequest.call(
						this,
						'DELETE',
						`/api/v1/webhook-subscriptions/${webhookId}`,
					);
				} catch (error) {
					// Already gone (404) is fine; anything else may leave a subscription behind in anny
					if (getHttpCode(error) !== '404') {
						this.logger.warn(
							`Could not delete anny webhook subscription ${webhookId}: ${(error as Error).message}`,
						);
					}
				}

				delete staticData.webhookId;
				delete staticData.signingKey;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const body = this.getBodyData();
		const headers = this.getHeaderData();

		// anny signs every call with the subscription's signing key (header "Signature")
		const signingKey = this.getWorkflowStaticData('node').signingKey as string | undefined;
		const { rawBody } = this.getRequestObject() as { rawBody?: Buffer };
		if (signingKey && (!Buffer.isBuffer(rawBody) || !isValidSignature(rawBody, headers.signature, signingKey))) {
			this.getResponseObject().status(401).send('Invalid signature').end();
			return { noWebhookResponse: true };
		}

		return {
			workflowData: [
				[
					{
						json: {
							event: body.event ?? headers['x-anny-event'] ?? 'unknown',
							timestamp: body.triggered_at ?? new Date().toISOString(),
							...body,
						},
					},
				],
			],
		};
	}
}
