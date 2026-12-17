# Clinia Context Engine Studio

An open-source app you clone and run locally to explore your own [Clinia Context Engine](https://docs.clinia.com/docs/get-started/introduction) workspace through an interface: ingest patient records, browse what the engine made of them, and chat with a sample agent grounded in the result.

It's a free developer tool. Everything Studio does is already available through the Context Engine API — Studio means you don't have to build an interface first to see any of it. It doubles as the reference implementation for wiring your own app to a workspace: the REST calls, the agent, and the MCP surface are all here to read and copy.

The engine turns fragmented health records (FHIR R4 bundles, C-CDA documents, loose clinical notes) into one resolved, time-ordered patient story that agents can reason over. Studio is the window onto that — above all onto the normalization and entity resolution, which are the hardest parts to appreciate from raw API responses.

> [!IMPORTANT]
> **Studio needs a workspace. It has no clinical data of its own and no embedded engine.** Provision one in the [Clinia Console](https://console.clinia.cloud) and create API credentials — self-serve, on any tier including the free one, with no sales conversation in the way. Studio inherits whatever access those credentials have, so there's no second auth model to configure. Without them it refuses to start.

Studio is a local starting point and a tool for poking at your own data. It is not a hosted, production, or supported end-user product.

![Studio Screenshot](docs/studio.png)

## What you can do with it

- **Ingest a patient record** — drop a folder of FHIR, CDA, or document files and watch the engine resolve entities across them.
- **Browse the virtual file system** — navigate the patient story as paths rather than as raw resources, and read each file as a **Narrative**, **Compact**, or **Structured** view.
- **Chat over the record** — ask questions answered by a tool-using agent that reads the VFS over MCP and cites the files it used, on the Anthropic or OpenAI model you pick for each chat.
- **Keep the thread** — chats are listed per patient and reopen where you left them, stored in an embedded Postgres database by default, or in a Postgres server you point it at.

## Prerequisites

| What                                          | Why                                                                                                                                                                                                        |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Node.js 20.9+**                             | Required by Next.js 16. `.nvmrc` pins 26, which is what Studio is built and tested on.                                                                                                                     |
| **pnpm 12+**                                  | The `packageManager` field pins the exact version; `corepack enable` will honour it.                                                                                                                       |
| **A Clinia workspace**                        | Where your patient data actually lives. Created in the [Clinia Console](https://console.clinia.cloud).                                                                                                     |
| **Workspace OAuth credentials, Read & Write** | Studio ingests data and creates patients, so read-only credentials will fail on those actions. See [Authentication and Credentials](https://docs.clinia.com/docs/platform/authentication-and-credentials). |

## Quickstart

```bash
git clone https://github.com/clinia/context-engine-studio.git
cd context-engine-studio
```

Create `.env.local` with your workspace and credentials:

```bash
cat > .env.local <<'EOF'
CLINIA_CONTEXT_ENGINE_API_URL=https://<workspace-id>.w.clinia.cloud
CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_ID=<your-client-id>
CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_SECRET=<your-client-secret>
EOF
```

Then install and run:

```bash
pnpm install
pnpm dev
```

Studio creates and migrates its local chat database when it starts.

Open <http://localhost:3000>. With no patients in the workspace yet, Studio sends you straight to onboarding to create your first one.

## Models

The **Models** page (`/<org>/models`), opened from **Models** in the sidebar, manages the providers the chat can use. Only the chat needs one; Anthropic and OpenAI are supported.

- **Connections**: a provider and its API key. Studio encrypts the key with `STUDIO_SECRET_KEY` before storing it and never sends it back to the browser; the page shows only its last four characters. Leave the key empty when editing to keep it.
- **Test**: makes a one-token call with one tool attached, since the chat needs tool calling, and shows whether it passed.

A connection whose key no longer opens with the secret key is marked **Re-enter key**.

Each chat has a model picker in its header, listing every connection's models as the provider reports them. A chat keeps the model it was given, and a new chat starts on the last model picked. The first connection you add sets the starting model; deleting that connection moves new chats to another one.

## Configuration

Every variable is read server-side. Only the `FARO_*` variables of [browser monitoring](#browser-monitoring) reach the browser.

### Required

| Variable                                    | Description                                                                                                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CLINIA_CONTEXT_ENGINE_API_URL`             | Base URL of your workspace, e.g. `https://<workspace-id>.w.clinia.cloud`. Studio derives the MCP endpoint the chat assistant uses by appending `/mcp`. |
| `CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_ID`     | OAuth client ID from the Console.                                                                                                                      |
| `CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_SECRET` | OAuth client secret. Shown once at creation and never retrievable — if lost, delete the credential and make a new one.                                 |

Every Clinia workspace is secured, so all three variables above are required and the app fails at startup without them. Clinia's authorization server is the default; nothing else needs configuring for a hosted workspace.

### Optional

| Variable                     | Default                  | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STUDIO_DATABASE_URL`        | `file:./.data/studio-db` | Database holding chat history for the sidebar and reopening. `file:<path>` opens an embedded [PGlite](https://pglite.dev) database, used by one process at a time; `postgres://…` connects to a Postgres server. Studio migrates a PGlite database when it starts; migrate a Postgres one with `pnpm cli deps migrate`.                                                                                                                                               |
| `STUDIO_SECRET_KEY`          | generated with PGlite    | Base64 of 32 random bytes (`pnpm cli secrets generate-key`), the key that encrypts the secrets Studio stores, such as model API keys. Required when `STUDIO_DATABASE_URL` is a Postgres server, and the same on every Studio process that shares it. With PGlite and no key set, Studio generates `secret.key` beside the database and reuses it. A lost key leaves stored secrets unreadable; to change it, see [Rotating the secret key](#rotating-the-secret-key). |
| `STUDIO_SECRET_KEY_PREVIOUS` | none                     | Comma-separated keys being retired. Secrets sealed with them still open, and Studio seals them again with `STUDIO_SECRET_KEY` when it starts.                                                                                                                                                                                                                                                                                                                         |
| `STUDIO_ORG_SLUG`            | `local`                  | Slug of your workspace's organization, the first segment of every page's path, as in `/<org-slug>/workspaces/<workspace-id>/…` and `/<org-slug>/models`. The workspace id comes from your credentials, else from `CLINIA_CONTEXT_ENGINE_API_URL`. Pages opened without these segments, such as `/`, redirect to them.                                                                                                                                                 |

### Telemetry

Studio exports traces, metrics and logs over OpenTelemetry (OTLP/HTTP) when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and exports nothing without it; it then writes its logs to stdout as JSON lines. The exporters read the standard `OTEL_EXPORTER_OTLP_*` variables, such as `OTEL_EXPORTER_OTLP_HEADERS` for an API key, and `OTEL_RESOURCE_ATTRIBUTES`. Every signal carries `service.name` = `Clinia Context Engine Studio`. No signal carries an access token, a refresh token, an authorization code or a cookie value. Trace spans carry request paths, which include patient ids, and the workspace's `tenant.id`; metrics carry no patient or user id. With export on, logs go to OTLP only, not to stdout, and carry `audience` = `application`.

### Browser monitoring

Studio reports browser errors, web vitals, page views and traces to a [Grafana Faro](https://grafana.com/docs/grafana-cloud/monitor-applications/frontend-observability/) collector when `FARO_URL` is set. Without it, the browser loads no Faro code and sends nothing.

| Variable           | Default                                         |                                                                                                                                                   |
| ------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FARO_URL`         | unset                                           | The collector URL, such as `https://<your-faro-collector>/collect/<app-key>`. Its origin is added to the Content-Security-Policy's `connect-src`. |
| `FARO_NAME`        | `Clinia Context Engine Studio`                  | The app name on every event.                                                                                                                      |
| `FARO_NAMESPACE`   | `context-engine-studio`                         | The app namespace on every event.                                                                                                                 |
| `FARO_ENVIRONMENT` | `production`, or `development` under `pnpm dev` | The environment on every event.                                                                                                                   |
| `FARO_DEBUG`       | `false`                                         | Verbose Faro SDK logging in the browser console.                                                                                                  |

The server reads these at startup and hands them to the browser, so one build serves any collector. Every event carries the studio's version as its app version and release. Pages are named by their route, such as `/[org]/workspaces/[workspace]/patients/[patientId]`, never by their ids. Before an event leaves the browser, Studio drops the message of every error, keeping its type and stack, reduces every URL and path to its route, without query or hash, drops values under cookie, authorization and token keys, and replaces tokens, emails, FHIR references and ids in the rest of its text. Console output is not captured. Trace headers go to Studio's own origin only, so its server spans join the browser's traces when [telemetry](#telemetry) is on.

### Rotating the secret key

1. Generate a key with `pnpm cli secrets generate-key`.
2. Set it as `STUDIO_SECRET_KEY`, and move the old key to `STUDIO_SECRET_KEY_PREVIOUS`. With PGlite and no key set, the old key is the content of `secret.key` beside the database.
3. Restart Studio. It seals every stored secret again with the new key and logs how many it sealed. `pnpm cli secrets rotate` does the same without a restart.
4. Remove `STUDIO_SECRET_KEY_PREVIOUS`.

With several Studio processes, give every process the new key in `STUDIO_SECRET_KEY_PREVIOUS` first, then make it the current key: a process that does not know the new key cannot read secrets another has sealed with it.

## Try it with synthetic data

If you don't have a de-identified record to hand, use **Jeanne Tremblay** — a fully synthetic 72-year-old patient with a decade of COPD-anchored history across primary care, respirology, physiotherapy, gastroenterology, radiology, and an emergency admission. Ingesting the FHIR bundle and the CDA documents together exercises cross-source entity resolution, which is the interesting part.

- [jeanne-tremblay.zip](https://docs.clinia.com/samples/jeanne-tremblay.zip) — FHIR bundle plus the C-CDA documents
- [fhir-bundle.json](https://docs.clinia.com/samples/fhir-bundle.json) — the FHIR R4 bundle alone

Unzip it and drop the folder onto the onboarding dropzone.

**Provenance.** This dataset is entirely synthetic. It describes no real person and contains no protected health information; every name, identifier, date, and clinical event in it was generated. See the [Synthetic Patient Dataset](https://docs.clinia.com/docs/patients/synthetic-patient) documentation for the full contents and timeline.

## Getting help

| You have                                        | Go here                                                                                                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A question about Studio, or an idea             | [Discussions](https://github.com/clinia/context-engine-studio/discussions)                                                                                                     |
| A bug in Studio itself                          | [Issues](https://github.com/clinia/context-engine-studio/issues)                                                                                                               |
| A fix you've already written                    | Open an [issue](https://github.com/clinia/context-engine-studio/issues) describing it — we can't merge a pull request here, but we can make the change upstream and credit you |
| A workspace, credential, ingest, or API problem | <support@clinia.com> — these are service-side and can't be diagnosed from this repository                                                                                      |

## About this repository

**The code is open. The project is not open to contributions.**

Studio is [Apache-2.0](LICENSE) licensed, and we mean that fully: read it, fork it, run it, copy patterns out of it, build a product on it. What we don't take is pull requests.

That isn't a policy so much as a description of how this repository works. It is a **read-only mirror**, published from Clinia's internal monorepo on each release and tagged with the same version as the engine and its client. The release job replaces `main` wholesale, and the branch rules admit no other writer — so a pull request opened here cannot be merged, by us or by anyone. The git history is release-grained rather than PR-grained for the same reason. See the [changelog](https://docs.clinia.com/changelog) for what changed in each version — it covers Studio and the engine together, since they release as one — and [`CONTRIBUTING.md`](CONTRIBUTING.md) for the long form of this.

None of which makes your report pointless. Bugs and questions do reach the team, and anything fixed upstream appears here in a later release. That path is open, on a best-effort basis; see [Getting help](#getting-help).
