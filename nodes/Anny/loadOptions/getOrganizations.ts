import type { IDataObject, ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';
import { annyApiRequest, annyApiRequestAllItems, unwrapResponse } from '../shared/transport';

export async function getOrganizations(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	// Without `o`: the selected organization may be one the account can no longer access
	const user = unwrapResponse(
		await annyApiRequest.call(this, 'GET', '/api/v1/user', {}, undefined, { withOrganization: false }),
	) as IDataObject;
	const organizations = await annyApiRequestAllItems.call(
		this,
		`/api/v1/users/${user.id}/organizations`,
		{},
		{ withOrganization: false, pageSize: 15 }, // the organizations endpoint allows at most 15
	);

	const options = organizations
		.map((organization) => ({
			name: String(organization.name ?? organization.id),
			value: String(organization.id),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));

	return [
		{
			name: 'Active Organization',
			value: '',
			description: 'The organization that is active for your account in anny',
		},
		...options,
	];
}
