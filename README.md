# n8n-nodes-anny

This is an n8n community node for the [anny](https://anny.co) booking platform. It lets you manage bookings, customers, orders, invoices, resources, and services, plus react to anny webhooks inside n8n.

anny offers scheduling, payments, and resource management for online booking flows.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/reference/license/) workflow automation platform.

[Installation](#installation)  
[Operations](#operations)  
[Credentials](#credentials)  
[Compatibility](#compatibility)  
[Usage](#usage)  
[Resources](#resources)  
[Version history](#version-history)  

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation.

## Operations

**anny** node:

- Bookings: get, list (with filters), cancel, check in, check out
- Customers: create, get, list (with filters), update, delete
- Orders, invoices, plan subscriptions, services, resources: get and list with filters and includes
- Get Many: *Return All* or up to a *Limit*, with search, sort, custom filters and *Simplify*
- Availability: upcoming intervals, start times and end times for a service (optionally on one resource)

**anny Trigger** node (webhooks):

- Bookings: created, confirmed, updated, canceled, started, ended, checked in, checked out, deleted
- Customers: created, updated, deleted
- Orders: created, updated, deleted
- Invoices: created, updated, finalised, deleted

## Credentials

Two ways to sign in, both with a region (anny.co, anny.eu, staging or local):

- **anny OAuth2 API**: OAuth2 with preconfigured scopes; pick your region and complete the OAuth flow.
- **anny Access Token API**: an access token from the anny admin interface.

Both credentials are tested by fetching your user profile from the selected region.

## Compatibility

- Built with nodes API v1 via `@n8n/node-cli` 1.6.5; use a current n8n release.
- The **anny** node has two versions. Workflows created before 1.1 keep version 1 (*Page Size* / *Page Number*); new nodes use 1.1 (*Return All* / *Limit*, flat records from every operation).

## Usage

- Add an **anny OAuth2 API** or **anny Access Token API** credential first and choose the right region.
- Pick the **Organization** in each node if your account belongs to more than one. Left empty, the node works in the organization that is active for your account in anny, which changes when you switch organization there.
- Use the **anny** node to read and manage bookings, customers and the other resources; include related data via the `include` field when needed.
- Use the **anny Trigger** node to react to anny events; it creates the webhook subscription when the workflow is activated, removes it when it is deactivated, and rejects calls without a valid anny signature.
- For endpoints the node doesn't cover, use n8n's **HTTP Request** node against the [anny API](https://docs.anny.co).

## Resources

- [anny API documentation](https://docs.anny.co)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)

## Version history

See [CHANGELOG.md](CHANGELOG.md).
