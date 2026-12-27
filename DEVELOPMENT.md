# anny n8n node – development guide

An n8n community node package for the anny API. It ships two nodes (**anny** and **anny Trigger**)
and two credentials (**Anny OAuth2 API** and **Anny Access Token API**). The rules n8n sets for
community nodes are in [AGENTS.md](AGENTS.md) and [.agents/](.agents); read them before changing
nodes or credentials.

## Project structure

```
├── credentials/
│   ├── AnnyOAuth2Api.credentials.ts       # OAuth2 (preconfigured clients per region)
│   └── AnnyAccessTokenApi.credentials.ts  # access token from the anny admin
├── icons/anny.svg                         # anny Butterfly, used by nodes and credentials
├── nodes/Anny/
│   ├── Anny.node.ts                       # action node: properties + execute
│   ├── AnnyTrigger.node.ts                # webhook trigger: subscription lifecycle + signature check
│   ├── Anny*.node.json                    # codex (categories)
│   ├── __schema__/                        # JSON schemas of the records
│   ├── listSearch/                        # resource locator lists (bookings, customers, …)
│   ├── loadOptions/getOrganizations.ts    # organization dropdown (both nodes)
│   └── shared/
│       ├── transport.ts                   # annyApiRequest, all pages, response unwrapping
│       ├── descriptions.ts                # shared properties
│       └── utils.ts                       # JSON:API payloads, date formatting, Simplify
└── package.json                           # `n8n` section registers nodes and credentials
```

## How it talks to anny

- **Regions:** `co` → `b.anny.co`, `eu` → `b.anny.eu`, `staging` → `b.staging.anny.co`,
  `local` → `anny.test` (`getBaseUrl` in `shared/transport.ts`; the credential test URLs use the same hosts).
- **Organization:** both nodes have an *Organization* parameter, sent as `?o=<id>`. Left empty,
  anny uses the organization that is active for the account, which changes when the user switches
  organization in anny. A token with a `tenant` claim is always bound to its organization.
- **Responses:** requests send `Accept: application/json`, which returns flat records instead of
  JSON:API: a list is a bare array (no paging meta), a single record a plain object. Booking cancel /
  check-in / check-out ask for JSON:API; `unwrapResponse` flattens JSON:API documents.
- **Pages:** `annyApiRequestAllItems` asks for 30 per page (15 for organizations, the endpoint's
  maximum) and reads until an empty page, or stops when a page repeats the previous one.
- **Errors:** `annyApiRequest` throws a `NodeApiError` with the HTTP status (`httpCode`) and anny's
  error text, e.g. `[422] Invalid: …`.
- **Webhooks:** the trigger creates a webhook subscription on activation and deletes it on
  deactivation. anny signs each call with the subscription's `signing_key` (HMAC-SHA256 of the raw
  body, hex, header `Signature`); the trigger keeps the key in the workflow's static data and answers
  401 when the signature doesn't match.

## Node versions

The **anny** node has light versions (`version: [1, 1.1]`). Saved workflows keep the version they
were created with, so a change in output or parameters goes into a new version and is gated with
`this.getNode().typeVersion` and `'@version'` display options.

| Version | Behaviour |
|---------|-----------|
| 1 | Get Many with *Page Size* / *Page Number*; booking actions and customer create / update return the response body as anny sends it; Update skips empty fields |
| 1.1 | Get Many with *Return All* / *Limit*; every operation returns flat records; an Update field that is added but left empty is cleared |

Fixes that apply to both versions: dates without an offset are read in the node's *Timezone*
(before: the n8n server's time zone), Create Customer sends *Mobile*, Delete Customer returns
`{ id, deleted: true }`.

## Run it locally

```bash
npm ci
npm run dev     # starts n8n on http://localhost:5678 with this package linked, rebuilds on change
```

Add an **Anny OAuth2 API** credential (region *Sandbox (Staging)* for testing) or an
**Anny Access Token API** credential with a token from the anny admin, then use the nodes.

| Command | Purpose |
|---------|---------|
| `npm run build` | Compile to `dist/` |
| `npm run dev` | n8n with this node, watch mode |
| `npm run lint` | n8n's community node rules (strict mode: `eslint.config.mjs` must stay the default) |
| `npm run lint:fix` | Fix what can be fixed |
| `npm run release` | Bump version, changelog, tag and push (see below) |

## Release

n8n requires community nodes to be published from GitHub Actions with npm provenance.

Before releasing, run n8n's verification scan on the working tree:
`npx @n8n/scan-community-package .`. It ignores `eslint-disable` comments, so a rule that
`npm run lint` lets through with a disable comment can still fail verification. That is why the
credential names are title case (**Anny OAuth2 API**): the scan requires it, while node names may
stay lowercase.

1. `npm run release` on `main` with a clean working tree: lint, build, version bump, `CHANGELOG.md`,
   commit, tag (e.g. `1.2.0`), push and a GitHub release. `n8n-node release` only runs on a branch
   named `main`.
2. The tag starts `.github/workflows/publish.yml`, which publishes to npm with provenance. It needs
   npm Trusted Publishing for `anny-co/anny-n8n` (`publish.yml`) or an `NPM_TOKEN` secret; the setup
   is described at the top of the workflow.
