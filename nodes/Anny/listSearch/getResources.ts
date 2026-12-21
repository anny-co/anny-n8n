import type {
	ILoadOptionsFunctions,
	INodeListSearchItems,
	INodeListSearchResult,
	IDataObject,
} from 'n8n-workflow';
import { annyApiRequest } from '../shared/transport';

interface ResourceItem {
	id: string;
	name: string;
	slug: string
}

export async function getResources(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const page = paginationToken ? +paginationToken : 1;
	const perPage = 30;

	const qs: Record<string, string | number> = {
		'page[number]': page,
		'page[size]': perPage,
	};

	if (filter) {
		qs['filter[search]'] = filter;
	}

	let items: ResourceItem[] = [];

	const response = await annyApiRequest.call(this, 'GET', '/api/v1/resources', qs) as IDataObject;
	items = (response.data || response) as ResourceItem[];

	const results: INodeListSearchItems[] = (Array.isArray(items) ? items : []).map((item: ResourceItem) => {
		const name = item.name;
		
		return {
			name: `${name}`,
			value: item.id,
		};
	});

	// Flat JSON lists carry no paging meta: a full page means there may be more
	const hasMore = results.length === perPage;
	
	const nextPaginationToken = hasMore ? String(page + 1) : undefined;

	return { results, paginationToken: nextPaginationToken };
}
