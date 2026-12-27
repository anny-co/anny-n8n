import type {
	IExecuteFunctions,
	JsonObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchResult,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { getBookings } from './listSearch/getBookings';
import { getServices } from './listSearch/getServices';
import { getResources } from './listSearch/getResources';
import { getCustomers } from './listSearch/getCustomers';
import { getOrganizations } from './loadOptions/getOrganizations';
import { annyApiRequest, annyApiRequestAllItems, unwrapResponse } from './shared/transport';
import { simplifyByResource, toJsonApiPayload, formatDateTime } from './shared/utils';
import {
	bookingSelect,
	serviceSelect,
	resourceSelect,
	customerSelect,
	orderSelect,
	invoiceSelect,
	planSubscriptionSelect,
	includeField,
	organizationField,
	returnAllField,
	limitField,
	pageSizeField,
	pageNumberField,
	searchFilter,
	customFiltersField,
	baseSortField,
	bookingSortField,
	resourceSortField,
} from './shared/descriptions';

/** The collections that have Get and Get Many, with their endpoint and default includes. */
const collections: Record<string, { endpoint: string; idParameter: string; defaultInclude: string }> = {
	booking: { endpoint: '/api/v1/bookings', idParameter: 'bookingId', defaultInclude: 'resource,service,customer' },
	customer: { endpoint: '/api/v1/customers', idParameter: 'customerId', defaultInclude: 'address' },
	invoice: { endpoint: '/api/v1/invoices', idParameter: 'invoiceId', defaultInclude: 'items' },
	order: {
		endpoint: '/api/v1/orders',
		idParameter: 'orderId',
		defaultInclude: 'customer.address,bookings.resource,bookings.service,invoice.items',
	},
	planSubscription: { endpoint: '/api/v1/plan-subscriptions', idParameter: 'planSubscriptionId', defaultInclude: 'customer,plan' },
	resource: { endpoint: '/api/v1/resources', idParameter: 'resourceId', defaultInclude: 'category,group,location' },
	service: { endpoint: '/api/v1/services', idParameter: 'serviceId', defaultInclude: 'group' },
};

/** Customer form fields and the API attributes they map to. */
const customerAttributes: Record<string, string> = {
	givenName: 'given_name',
	familyName: 'family_name',
	phone: 'phone',
	mobile: 'mobile',
	company: 'company',
};

export class Anny implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'anny',
		name: 'anny',
		icon: { light: 'file:../../icons/anny.svg', dark: 'file:../../icons/anny.svg' },
		group: ['transform'],
		// 1.1: Return All / Limit instead of page fields, unwrapped single records, clearable update fields
		version: [1, 1.1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Interact with the anny booking platform',
		defaults: {
			name: 'anny',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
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
			organizationField,
			// Resource selector
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Availability',
						value: 'availability',
					},
					{
						name: 'Booking',
						value: 'booking',
					},
					{
						name: 'Customer',
						value: 'customer',
					},
					{
						name: 'Invoice',
						value: 'invoice',
					},
					{
						name: 'Order',
						value: 'order',
					},
					{
						name: 'Plan Subscription',
						value: 'planSubscription',
					},
					{
						name: 'Resource',
						value: 'resource',
					},
					{
						name: 'Service',
						value: 'service',
					},
				],
				default: 'booking',
			},
			{
				displayName: 'Simplify',
				name: 'simplify',
				type: 'boolean',
				default: true,
				description: 'Whether to return a simplified version of the response instead of the raw data',
				displayOptions: {
					show: {
						resource: ['booking', 'customer', 'invoice', 'order', 'planSubscription', 'resource', 'service'],
						operation: ['get', 'getAll'],
					},
				},
			},

			// ==================== AVAILABILITY OPERATIONS ====================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['availability'],
					},
				},
				options: [
					{
						name: 'Get End Times',
						value: 'getEndTimes',
						action: 'Get end times',
						description: 'Get all interval end dates for a start datetime',
					},
					{
						name: 'Get Start Times',
						value: 'getStartTimes',
						action: 'Get start times',
						description: 'Get all interval start dates for a given date',
					},
					{
						name: 'Get Upcoming Intervals',
						value: 'getUpcomingIntervals',
						action: 'Get upcoming intervals',
						description: 'Get a list of upcoming available intervals',
					},
				],
				default: 'getUpcomingIntervals',
			},
			// Availability - Resource ID (optional, but listed first)
			{
				...resourceSelect,
				required: false,
				description: 'Optionally filter by specific resource',
				displayOptions: {
					show: {
						resource: ['availability'],
					},
				},
			},
			// Availability - Service ID (required for all operations)
			{
				...serviceSelect,
				description: 'The service to check availability for',
				displayOptions: {
					show: {
						resource: ['availability'],
					},
				},
			},
			// Availability - Service Quantity
			{
				displayName: 'Service Quantity',
				name: 'serviceQuantity',
				type: 'number',
				required: true,
				default: 1,
				typeOptions: {
					minValue: 1,
				},
				description: 'Quantity of the service to book',
				displayOptions: {
					show: {
						resource: ['availability'],
					},
				},
			},
			// Availability - Timezone (required for all operations)
			{
				displayName: 'Timezone',
				name: 'timezone',
				type: 'string',
				default: 'Europe/Berlin',
				required: true,
				placeholder: 'e.g., Europe/Berlin',
				description: 'User timezone for availability calculation',
				displayOptions: {
					show: {
						resource: ['availability'],
					},
				},
			},
			// Availability - options for getUpcomingIntervals
			{
				displayName: 'Options',
				name: 'availabilityOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['availability'],
						operation: ['getUpcomingIntervals'],
					},
				},
				options: [
					{
						displayName: 'Start Date',
						name: 'startDate',
						type: 'dateTime',
						default: '',
						description:
							'Start date for pagination (use page_end_date from previous response to get more intervals)',
					},
				],
			},
			// Start Date used to be a top-level field. Kept hidden so saved workflows keep their value.
			{
				displayName: 'Start Date (Legacy)',
				name: 'startDate',
				type: 'hidden',
				default: '',
				displayOptions: {
					show: {
						resource: ['availability'],
						operation: ['getUpcomingIntervals'],
					},
				},
			},
			// Availability - Date for getStartTimes
			{
				displayName: 'Date',
				name: 'availabilityDate',
				type: 'string',
				default: '',
				placeholder: 'YYYY-MM-DD',
				required: true,
				description: 'The date to get start times for (YYYY-MM-DD format)',
				displayOptions: {
					show: {
						resource: ['availability'],
						operation: ['getStartTimes'],
					},
				},
			},
			// Availability - DateTime for getEndTimes
			{
				displayName: 'Start Date Time',
				name: 'dateTime',
				type: 'dateTime',
				default: '',
				required: true,
				description: 'The start datetime to get end times for',
				displayOptions: {
					show: {
						resource: ['availability'],
						operation: ['getEndTimes'],
					},
				},
			},

			// ==================== BOOKING OPERATIONS ====================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['booking'],
					},
				},
				options: [
					{
						name: 'Cancel',
						value: 'cancel',
						action: 'Cancel booking',
						description: 'Cancel an existing booking',
					},
					{
						name: 'Check In',
						value: 'checkIn',
						action: 'Check in booking',
						description: 'Check in a customer for their booking',
					},
					{
						name: 'Check Out',
						value: 'checkOut',
						action: 'Check out booking',
						description: 'Check out a customer from their booking',
					},
					{
						name: 'Get',
						value: 'get',
						action: 'Get booking',
						description: 'Get a single booking by ID',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many bookings',
						description: 'Get multiple bookings',
					},
					// TODO: Re-enable instant booking when API issues are resolved
					// {
					// 	name: 'Instant Book',
					// 	value: 'instantBook',
					// 	action: 'Create instant booking',
					// 	description: 'Create an instant booking with a single request',
					// },
				],
				default: 'getAll',
			},
			// Booking ID for get, cancel, checkIn, checkOut
			{
				...bookingSelect,
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['get', 'cancel', 'checkIn', 'checkOut'],
					},
				},
			},
			// Include field for booking get operation
			{
				...includeField,
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['get'],
					},
				},
			},
			// Booking Get Many options
			{
				...returnAllField,
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['getAll'],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...limitField,
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['getAll'],
						returnAll: [false],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...pageSizeField,
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			{
				...pageNumberField,
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			// Include field for booking getAll operation
			{
				...includeField,
				description: 'Comma-separated related entities to include (e.g., "customer,resource,service")',
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['getAll'],
					},
				},
			},
			// Search field for booking getAll operation
			{
				...searchFilter,
				description: 'Search bookings by various fields',
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['getAll'],
					},
				},
			},
			// Custom filters for booking getAll operation
			{
				...customFiltersField,
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['getAll'],
					},
				},
			},
			// Sorting for booking getAll operation
			{
				...bookingSortField,
				displayOptions: {
					show: {
						resource: ['booking'],
						operation: ['getAll'],
					},
				},
			},
			// // Instant Book operation fields
			// {
			// 	...resourceSelect,
			// 	description: 'The resource to book',
			// 	displayOptions: {
			// 		show: {
			// 			resource: ['booking'],
			// 			operation: ['instantBook'],
			// 		},
			// 	},
			// },
			// {
			// 	...serviceSelect,
			// 	required: false,
			// 	description: 'The service to book (optional)',
			// 	displayOptions: {
			// 		show: {
			// 			resource: ['booking'],
			// 			operation: ['instantBook'],
			// 		},
			// 	},
			// },
			// {
			// 	displayName: 'Date Mode',
			// 	name: 'dateMode',
			// 	type: 'options',
			// 	options: [
			// 		{
			// 			name: 'Date Only',
			// 			value: 'dateOnly',
			// 			description: 'Pick the first available interval on this day',
			// 		},
			// 		{
			// 			name: 'Date Time Range',
			// 			value: 'dateTimeRange',
			// 			description: 'Specify exact start and end date/time',
			// 		},
			// 	],
			// 	default: 'dateOnly',
			// 	displayOptions: {
			// 		show: {
			// 			resource: ['booking'],
			// 			operation: ['instantBook'],
			// 		},
			// 	},
			// 	description: 'Choose how to specify the booking time',
			// },
			// {
			// 	displayName: 'Date',
			// 	name: 'date',
			// 	type: 'string',
			// 	default: '',
			// 	placeholder: 'YYYY-MM-DD',
			// 	required: true,
			// 	description: 'Use YYYY-MM-DD format. This will choose the first available interval on this day.',
			// 	displayOptions: {
			// 		show: {
			// 			resource: ['booking'],
			// 			operation: ['instantBook'],
			// 			dateMode: ['dateOnly'],
			// 		},
			// 	},
			// },
			// {
			// 	displayName: 'Start Date Time',
			// 	name: 'startDateTime',
			// 	type: 'dateTime',
			// 	default: '',
			// 	required: true,
			// 	description: 'The start date and time of the booking',
			// 	displayOptions: {
			// 		show: {
			// 			resource: ['booking'],
			// 			operation: ['instantBook'],
			// 			dateMode: ['dateTimeRange'],
			// 		},
			// 	},
			// },
			// {
			// 	displayName: 'End Date Time',
			// 	name: 'endDateTime',
			// 	type: 'dateTime',
			// 	default: '',
			// 	required: true,
			// 	description: 'The end date and time of the booking',
			// 	displayOptions: {
			// 		show: {
			// 			resource: ['booking'],
			// 			operation: ['instantBook'],
			// 			dateMode: ['dateTimeRange'],
			// 		},
			// 	},
			// },
			// {
			// 	displayName: 'Additional Fields',
			// 	name: 'instantBookAdditionalFields',
			// 	type: 'collection',
			// 	placeholder: 'Add Field',
			// 	default: {},
			// 	displayOptions: {
			// 		show: {
			// 			resource: ['booking'],
			// 			operation: ['instantBook'],
			// 		},
			// 	},
			// 	options: [
			// 		{
			// 			displayName: 'Notes',
			// 			name: 'notes',
			// 			type: 'string',
			// 			typeOptions: {
			// 				rows: 3,
			// 			},
			// 			default: '',
			// 			description: 'Notes for the booking',
			// 		},
			// 	],
			// },

			// ==================== CUSTOMER OPERATIONS ====================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['customer'],
					},
				},
				options: [
					{
						name: 'Create',
						value: 'create',
						action: 'Create customer',
						description: 'Create a new customer',
					},
					{
						name: 'Delete',
						value: 'delete',
						action: 'Delete customer',
						description: 'Delete an existing customer',
					},
					{
						name: 'Get',
						value: 'get',
						action: 'Get customer',
						description: 'Get a single customer by ID',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many customers',
						description: 'Get multiple customers',
					},
					{
						name: 'Update',
						value: 'update',
						action: 'Update customer',
						description: 'Update an existing customer',
					},
				],
				default: 'getAll',
			},
			// Customer ID for get, update, delete
			{
				...customerSelect,
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['get', 'update', 'delete'],
					},
				},
			},
			// Include field for customer get operation
			{
				...includeField,
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['get'],
					},
				},
			},
			// Customer Create operation fields
			{
				displayName: 'Email',
				name: 'email',
				type: 'string',
				placeholder: 'name@email.com',
				default: '',
				required: true,
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['create'],
					},
				},
				description: 'The email address of the customer',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['create'],
					},
				},
				options: [
					{
						displayName: 'Company',
						name: 'company',
						type: 'string',
						default: '',
						description: 'The company name of the customer',
					},
					{
						displayName: 'Family Name',
						name: 'familyName',
						type: 'string',
						default: '',
						description: 'The family name (last name) of the customer',
					},
					{
						displayName: 'Given Name',
						name: 'givenName',
						type: 'string',
						default: '',
						description: 'The given name (first name) of the customer',
					},
					{
						displayName: 'Mobile',
						name: 'mobile',
						type: 'string',
						default: '',
						description: 'The mobile number of the customer',
					},
					{
						displayName: 'Phone',
						name: 'phone',
						type: 'string',
						default: '',
						description: 'The phone number of the customer',
					},
				],
			},
			// Customer Update operation fields
			{
				displayName: 'Update Fields',
				name: 'updateFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['update'],
					},
				},
				options: [
					{
						displayName: 'Company',
						name: 'company',
						type: 'string',
						default: '',
						description: 'The new company name of the customer',
					},
					{
						displayName: 'Email',
						name: 'email',
						type: 'string',
						placeholder: 'name@email.com',
						default: '',
						description: 'The new email address of the customer',
					},
					{
						displayName: 'Family Name',
						name: 'familyName',
						type: 'string',
						default: '',
						description: 'The new family name (last name) of the customer',
					},
					{
						displayName: 'Given Name',
						name: 'givenName',
						type: 'string',
						default: '',
						description: 'The new given name (first name) of the customer',
					},
					{
						displayName: 'Mobile',
						name: 'mobile',
						type: 'string',
						default: '',
						description: 'The new mobile number of the customer',
					},
					{
						displayName: 'Phone',
						name: 'phone',
						type: 'string',
						default: '',
						description: 'The new phone number of the customer',
					},
				],
			},
			// Customer Get Many options
			{
				...returnAllField,
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['getAll'],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...limitField,
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['getAll'],
						returnAll: [false],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...pageSizeField,
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			{
				...pageNumberField,
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			// Include field for customer getAll operation
			{
				...includeField,
				description: 'Comma-separated related entities to include (e.g., "address")',
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['getAll'],
					},
				},
			},
			// Search field for customer getAll operation
			{
				...searchFilter,
				description: 'Search customers by name, email, or other fields',
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['getAll'],
					},
				},
			},
			// Custom filters for customer getAll operation
			{
				...customFiltersField,
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['getAll'],
					},
				},
			},
			// Sorting for customer getAll operation
			{
				...baseSortField,
				displayOptions: {
					show: {
						resource: ['customer'],
						operation: ['getAll'],
					},
				},
			},

			// ==================== ORDER OPERATIONS ====================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['order'],
					},
				},
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get order',
						description: 'Get a single order by ID',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many orders',
						description: 'Get multiple orders',
					},
				],
				default: 'getAll',
			},
			// Order ID for get
			{
				...orderSelect,
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['get'],
					},
				},
			},
			// Include field for order get operation
			{
				...includeField,
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['get'],
					},
				},
			},
			// Order Get Many options
			{
				...returnAllField,
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['getAll'],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...limitField,
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['getAll'],
						returnAll: [false],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...pageSizeField,
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			{
				...pageNumberField,
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			// Include field for order getAll operation
			{
				...includeField,
				description: 'Comma-separated related entities to include (e.g., "customer,items")',
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['getAll'],
					},
				},
			},
			// Search field for order getAll operation
			{
				...searchFilter,
				description: 'Search orders by various fields',
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['getAll'],
					},
				},
			},
			// Custom filters for order getAll operation
			{
				...customFiltersField,
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['getAll'],
					},
				},
			},
			// Sorting for order getAll operation
			{
				...baseSortField,
				displayOptions: {
					show: {
						resource: ['order'],
						operation: ['getAll'],
					},
				},
			},

			// ==================== INVOICE OPERATIONS ====================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['invoice'],
					},
				},
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get invoice',
						description: 'Get a single invoice by ID',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many invoices',
						description: 'Get multiple invoices',
					},
				],
				default: 'getAll',
			},
			// Invoice ID for get
			{
				...invoiceSelect,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['get'],
					},
				},
			},
			// Include field for invoice get operation
			{
				...includeField,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['get'],
					},
				},
			},
			// Invoice Get Many options
			{
				...returnAllField,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getAll'],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...limitField,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getAll'],
						returnAll: [false],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...pageSizeField,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			{
				...pageNumberField,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			// Include field for invoice getAll operation
			{
				...includeField,
				description: 'Comma-separated related entities to include (e.g., "customer,items")',
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getAll'],
					},
				},
			},
			// Search field for invoice getAll operation
			{
				...searchFilter,
				description: 'Search invoices by various fields',
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getAll'],
					},
				},
			},
			// Custom filters for invoice getAll operation
			{
				...customFiltersField,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getAll'],
					},
				},
			},
			// Sorting for invoice getAll operation
			{
				...baseSortField,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getAll'],
					},
				},
			},

			// ==================== SERVICE OPERATIONS ====================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['service'],
					},
				},
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get service',
						description: 'Get a single service by ID',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many services',
						description: 'Get multiple services',
					},
				],
				default: 'getAll',
			},
			// Service ID for get
			{
				...serviceSelect,
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['get'],
					},
				},
			},
			// Include field for service get operation
			{
				...includeField,
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['get'],
					},
				},
			},
			// Service Get Many options
			{
				...returnAllField,
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...limitField,
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
						returnAll: [false],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...pageSizeField,
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			{
				...pageNumberField,
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			// Include field for service getAll operation
			{
				...includeField,
				description: 'Comma-separated related entities to include (e.g., "resources,add_ons")',
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
					},
				},
			},
			// Search field for service getAll operation
			{
				...searchFilter,
				description: 'Search services by name or other fields',
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
					},
				},
			},
			// Custom filters for service getAll operation
			{
				...customFiltersField,
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
					},
				},
			},
			// Sorting for service getAll operation
			{
				...baseSortField,
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
					},
				},
			},

			// ==================== RESOURCE OPERATIONS ====================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['resource'],
					},
				},
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get resource',
						description: 'Get a single resource by ID',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many resources',
						description: 'Get multiple resources',
					},
				],
				default: 'getAll',
			},
			// Resource ID for get
			{
				...resourceSelect,
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['get'],
					},
				},
			},
			// Include field for resource get operation
			{
				...includeField,
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['get'],
					},
				},
			},
			// Resource Get Many options
			{
				...returnAllField,
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['getAll'],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...limitField,
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['getAll'],
						returnAll: [false],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...pageSizeField,
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			{
				...pageNumberField,
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			// Include field for resource getAll operation
			{
				...includeField,
				description: 'Comma-separated related entities to include (e.g., "location,services")',
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['getAll'],
					},
				},
			},
			// Search field for resource getAll operation
			{
				...searchFilter,
				description: 'Search resources by name or other fields',
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['getAll'],
					},
				},
			},
			// Custom filters for resource getAll operation
			{
				...customFiltersField,
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['getAll'],
					},
				},
			},
			// Sorting for resource getAll operation
			{
				...resourceSortField,
				displayOptions: {
					show: {
						resource: ['resource'],
						operation: ['getAll'],
					},
				},
			},

			// ==================== PLAN SUBSCRIPTION OPERATIONS ====================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['planSubscription'],
					},
				},
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get plan subscription',
						description: 'Get a single plan subscription by ID',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many plan subscriptions',
						description: 'Get multiple plan subscriptions',
					},
				],
				default: 'getAll',
			},
			// Plan Subscription ID for get
			{
				...planSubscriptionSelect,
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['get'],
					},
				},
			},
			// Include field for plan subscription get operation
			{
				...includeField,
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['get'],
					},
				},
			},
			// Plan Subscription Get Many options
			{
				...returnAllField,
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['getAll'],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...limitField,
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['getAll'],
						returnAll: [false],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
			},
			{
				...pageSizeField,
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			{
				...pageNumberField,
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['getAll'],
						'@version': [1],
					},
				},
			},
			// Include field for planSubscription getAll operation
			{
				...includeField,
				description: 'Comma-separated related entities to include (e.g., "customer,plan")',
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['getAll'],
					},
				},
			},
			// Search field for planSubscription getAll operation
			{
				...searchFilter,
				description: 'Search plan subscriptions by various fields',
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['getAll'],
					},
				},
			},
			// Custom filters for planSubscription getAll operation
			{
				...customFiltersField,
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['getAll'],
					},
				},
			},
			// Sorting for plan subscription getAll operation
			{
				...baseSortField,
				displayOptions: {
					show: {
						resource: ['planSubscription'],
						operation: ['getAll'],
					},
				},
			},
		],
	};

	methods = {
		loadOptions: {
			getOrganizations,
		},
		listSearch: {
			getBookings,
			getServices,
			getResources,
			getCustomers,
			async getOrders(
				this: ILoadOptionsFunctions,
				filter?: string,
				paginationToken?: string,
			): Promise<INodeListSearchResult> {
				const page = paginationToken ? parseInt(paginationToken, 10) : 1;
				const qs: IDataObject = {
					'page[number]': page,
					'page[size]': 20,
				};

				if (filter) {
					qs['filter[search]'] = filter;
				}

				const response = await annyApiRequest.call(this, 'GET', '/api/v1/orders', qs);
				const data = ((response as IDataObject).data || response) as IDataObject[];

				const results = (Array.isArray(data) ? data : []).map((order) => {
					return {
						name: `Order #${order.number || order.id}`,
						value: order.id as string,
					};
				});

				// Flat JSON lists carry no paging meta: a full page means there may be more
				const hasMore = results.length === 20;

				return {
					results,
					paginationToken: hasMore ? String(page + 1) : undefined,
				};
			},
			async getInvoices(
				this: ILoadOptionsFunctions,
				filter?: string,
				paginationToken?: string,
			): Promise<INodeListSearchResult> {
				const page = paginationToken ? parseInt(paginationToken, 10) : 1;
				const qs: IDataObject = {
					'page[number]': page,
					'page[size]': 20,
				};

				if (filter) {
					qs['filter[search]'] = filter;
				}

				const response = await annyApiRequest.call(this, 'GET', '/api/v1/invoices', qs);
				const data = ((response as IDataObject).data || response) as IDataObject[];

				const results = (Array.isArray(data) ? data : []).map((invoice) => {
					return {
						name: `Invoice #${invoice.number || invoice.id}`,
						value: invoice.id as string,
					};
				});

				// Flat JSON lists carry no paging meta: a full page means there may be more
				const hasMore = results.length === 20;

				return {
					results,
					paginationToken: hasMore ? String(page + 1) : undefined,
				};
			},
			async getPlanSubscriptions(
				this: ILoadOptionsFunctions,
				filter?: string,
				paginationToken?: string,
			): Promise<INodeListSearchResult> {
				const page = paginationToken ? parseInt(paginationToken, 10) : 1;
				const qs: IDataObject = {
					'page[number]': page,
					'page[size]': 20,
				};

				if (filter) {
					qs['filter[search]'] = filter;
				}

				const response = await annyApiRequest.call(this, 'GET', '/api/v1/plan-subscriptions', qs);
				const data = ((response as IDataObject).data || response) as IDataObject[];

				const results = (Array.isArray(data) ? data : []).map((subscription) => {
					return {
						name: `Subscription #${subscription.number || subscription.id}`,
						value: subscription.id as string,
					};
				});

				// Flat JSON lists carry no paging meta: a full page means there may be more
				const hasMore = results.length === 20;

				return {
					results,
					paginationToken: hasMore ? String(page + 1) : undefined,
				};
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		// 1.1 returns unwrapped records and pages with Return All / Limit; 1 keeps the old output
		const isV11 = this.getNode().typeVersion >= 1.1;

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const collection = collections[resource];
				const shouldSimplify = ['get', 'getAll'].includes(operation)
					? (this.getNodeParameter('simplify', i) as boolean)
					: false;
				let response: IDataObject | IDataObject[] | undefined;

				// ==================== AVAILABILITY ====================
				if (resource === 'availability') {
					const serviceId = this.getNodeParameter('serviceId', i, '', { extractValue: true }) as string;
					const serviceQuantity = this.getNodeParameter('serviceQuantity', i, 1) as number;
					const timezone = this.getNodeParameter('timezone', i) as string;
					const resourceIdValue = this.getNodeParameter('resourceId', i, '', { extractValue: true }) as string;

					const qs: IDataObject = {
						[`service_id[${serviceId}]`]: serviceQuantity,
						timezone,
					};
					if (resourceIdValue) qs.resource_id = resourceIdValue;

					if (operation === 'getUpcomingIntervals') {
						const availabilityOptions = this.getNodeParameter('availabilityOptions', i, {}) as IDataObject;
						const startDate =
							(availabilityOptions.startDate as string | undefined) ||
							(this.getNodeParameter('startDate', i, '') as string);
						if (startDate) qs.start_date = formatDateTime(String(startDate), timezone);
						response = await annyApiRequest.call(this, 'GET', '/api/v1/availability/upcoming-intervals', qs, undefined, { itemIndex: i, jsonApiBody: false });
					} else if (operation === 'getStartTimes') {
						qs.date = this.getNodeParameter('availabilityDate', i) as string;
						response = await annyApiRequest.call(this, 'GET', '/api/v1/intervals/start', qs, undefined, { itemIndex: i, jsonApiBody: false });
					} else if (operation === 'getEndTimes') {
						const dateTime = this.getNodeParameter('dateTime', i) as string;
						qs.date_time = formatDateTime(String(dateTime), timezone);
						response = await annyApiRequest.call(this, 'GET', '/api/v1/intervals/end', qs, undefined, { itemIndex: i, jsonApiBody: false });
					}
				}

				// ==================== GET MANY (all collections) ====================
				else if (collection && operation === 'getAll') {
					const include = (this.getNodeParameter('include', i, '') as string) || collection.defaultInclude;
					const search = this.getNodeParameter('search', i, '') as string;
					const sort = this.getNodeParameter('sort', i, '') as string;
					const customFilters = this.getNodeParameter('customFilters', i, {}) as {
						filters?: Array<{ key: string; value: string }>;
					};

					const qs: IDataObject = {};
					if (include) qs.include = include;
					if (search) qs['filter[search]'] = search;
					if (sort) qs.sort = sort;
					for (const filter of customFilters.filters ?? []) {
						if (filter.key && filter.value) {
							qs[`filter[${filter.key}]`] = filter.value;
						}
					}

					if (isV11) {
						const returnAll = this.getNodeParameter('returnAll', i) as boolean;
						const limit = returnAll ? undefined : (this.getNodeParameter('limit', i) as number);
						response = await annyApiRequestAllItems.call(this, collection.endpoint, qs, { itemIndex: i, limit });
					} else {
						const pageSize = this.getNodeParameter('pageSize', i) as number;
						qs['page[size]'] = Math.min(pageSize, 30);
						qs['page[number]'] = this.getNodeParameter('pageNumber', i) as number;
						const result = await annyApiRequest.call(this, 'GET', collection.endpoint, qs, undefined, { itemIndex: i });
						response = (result.data || result) as IDataObject | IDataObject[];
					}
				}

				// ==================== GET (all collections) ====================
				else if (collection && operation === 'get') {
					const id = this.getNodeParameter(collection.idParameter, i, '', { extractValue: true }) as string;
					const include = (this.getNodeParameter('include', i, '') as string) || collection.defaultInclude;
					const qs: IDataObject = {};
					if (include) qs.include = include;
					const result = await annyApiRequest.call(this, 'GET', `${collection.endpoint}/${id}`, qs, undefined, { itemIndex: i });
					response = isV11 ? unwrapResponse(result) : result;
				}

				// ==================== BOOKING ACTIONS ====================
				else if (resource === 'booking') {
					const bookingId = this.getNodeParameter('bookingId', i, '', { extractValue: true }) as string;
					const options = { itemIndex: i, acceptJsonApi: true };
					let result: IDataObject | undefined;
					if (operation === 'cancel') {
						result = await annyApiRequest.call(this, 'GET', `/api/v1/bookings/${bookingId}/cancel`, {}, undefined, options);
					} else if (operation === 'checkIn') {
						result = await annyApiRequest.call(this, 'POST', `/api/v1/bookings/${bookingId}/check-in`, {}, {}, options);
					} else if (operation === 'checkOut') {
						result = await annyApiRequest.call(this, 'POST', `/api/v1/bookings/${bookingId}/check-out`, {}, {}, options);
					}
					if (result !== undefined) {
						response = isV11 ? unwrapResponse(result) : result;
					}
				}

				// ==================== CUSTOMER WRITES ====================
				else if (resource === 'customer') {
					if (operation === 'create') {
						const email = this.getNodeParameter('email', i) as string;
						const additionalFields = this.getNodeParameter('additionalFields', i) as IDataObject;

						const attributes: IDataObject = { email };
						for (const [field, attribute] of Object.entries(customerAttributes)) {
							if (additionalFields[field]) attributes[attribute] = additionalFields[field];
						}

						const body = toJsonApiPayload('customers', attributes);
						const result = await annyApiRequest.call(this, 'POST', '/api/v1/customers', {}, body, { itemIndex: i });
						response = isV11 ? unwrapResponse(result) : result;
					} else if (operation === 'update') {
						const customerId = this.getNodeParameter('customerId', i, '', { extractValue: true }) as string;
						const updateFields = this.getNodeParameter('updateFields', i) as IDataObject;

						const attributes: IDataObject = {};
						for (const [field, attribute] of Object.entries({ email: 'email', ...customerAttributes })) {
							const value = updateFields[field];
							if (isV11) {
								// A field the user added but left empty clears it
								if (value !== undefined) attributes[attribute] = value === '' ? null : value;
							} else if (value) {
								attributes[attribute] = value;
							}
						}
						if (isV11 && Object.keys(attributes).length === 0) {
							throw new NodeOperationError(this.getNode(), 'Add at least one field to update', { itemIndex: i });
						}

						const body = toJsonApiPayload('customers', attributes, undefined, customerId);
						const result = await annyApiRequest.call(this, 'PATCH', `/api/v1/customers/${customerId}`, {}, body, { itemIndex: i });
						response = isV11 ? unwrapResponse(result) : result;
					} else if (operation === 'delete') {
						const customerId = this.getNodeParameter('customerId', i, '', { extractValue: true }) as string;
						await annyApiRequest.call(this, 'DELETE', `/api/v1/customers/${customerId}`, {}, undefined, { itemIndex: i });
						response = { id: customerId, deleted: true };
					}
				}

				if (shouldSimplify && response !== undefined) {
					const payload = isV11 || Array.isArray(response) ? response : (response.data ?? response);
					response = simplifyByResource(resource, payload) as IDataObject | IDataObject[];
				}

				const resultItems = Array.isArray(response) ? response : [response ?? {}];
				for (const item of resultItems) {
					returnData.push({
						json: item,
						pairedItem: { item: i },
					});
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				const nodeError =
					error instanceof NodeApiError || error instanceof NodeOperationError
						? error
						: new NodeOperationError(this.getNode(), error as JsonObject, { itemIndex: i });
				throw nodeError;
			}
		}

		return [returnData];
	}
}
