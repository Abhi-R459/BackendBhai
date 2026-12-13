# BackendBhai

BackendBhai helps you answer three questions about a backend request. Which APIs did it call? Where did it spend time? Which dependency failed?

The System Topology Graph builds a map from live traffic. Select a request to highlight its path and see each observed caller, destination, method, path, status and duration.

| Start here | What you get | Requirements |
| --- | --- | --- |
| [Local Node.js inspector](#inspect-a-nodejs-app) | A live request dashboard for your app and its downstream HTTP calls | Node.js 20+ and npm |
| [ArrayMart demo](#run-the-arraymart-demo) | A sample store with instrumented services and a console for generating traffic and failures | Docker with Compose, Node.js 20+ and pnpm 9+ |
| [Standalone platform](#monitor-your-own-services) | Stored OpenTelemetry traces, a shared topology, endpoint discovery and request replay | Docker with Compose, Node.js 20+, pnpm 9+ and services that export OTLP traces |

## Inspect a Node.js app

Download the v0.1.2 tarball and save it next to your app's `package.json`. [Download `backendbhai-instrument-0.1.2.tgz`](./backendbhai-instrument-0.1.2.tgz)

Open a terminal in that directory. Install the tarball, then start your app with BackendBhai.

```sh
npm install --save-dev ./backendbhai-instrument-0.1.2.tgz
npx backendbhai npm run dev
```

`npx backendbhai` wraps your usual start command and starts the inspector. If your app uses `npm start`, run `npx backendbhai npm start`. For a direct Node.js entry point, run `npx backendbhai node server.js`.

1. Open the **Inspector** URL printed in the terminal. The dashboard listens on `127.0.0.1`.
2. Send a request to your app on its usual port. Choose a route that calls another API to see a dependency edge.
3. Select the request in the sidebar. For example, a `POST /checkout` that calls `GET /stock` shows both endpoints and the outcome of the inventory call.

The inspector records inbound Node.js HTTP requests and outbound calls made through `http`, `https` and Undici, including built-in `fetch`. It links loopback calls between instrumented servers in the same inspector session. Other HTTP destinations appear by host and port. Calls appear when response headers arrive or a connection fails.

The session keeps the most recent 500 inbound requests and up to 256 outbound calls per request in memory. It records paths and timings and omits query strings, headers and bodies. For database dependencies or linked traces across independently started services, use the standalone platform.

| Setting | Effect |
| --- | --- |
| `BACKENDBHAI_PORT` | Choose the inspector port. The CLI picks an available port by default. |
| `BACKENDBHAI_SERVICE_NAME` | Override the service label, which normally comes from the app's `package.json`. |
| `BACKENDBHAI_EMBEDDED=true` | Open the local inspector even if your shell already has an OTLP endpoint configured. |

See the [instrumentation package README](./packages/instrumentation/README.md) for package options and building a tarball from source.

## Run the ArrayMart demo

Start Docker and run these commands from the BackendBhai checkout. The Dockerfiles copy the built dashboard and demo services, so build them before starting Compose. If the platform is already running from the next section, stop it with `docker compose down` first to free the shared ports.

```sh
pnpm install
pnpm --filter devtools-ui build
pnpm --filter "./apps/demo-store/*" -r build
docker compose -p backendbhai-demo -f docker-compose.yml -f docker-compose.demo.yml up -d --build
```

The demo uses its own Compose project so its PostgreSQL volume can initialize the ArrayMart and telemetry databases together.

| URL | What to open |
| --- | --- |
| [localhost:4001](http://localhost:4001) | BackendBhai dashboard and API |
| [localhost:4003](http://localhost:4003) | ArrayMart storefront |
| [localhost:4002](http://localhost:4002) | ArrayMart Ops Console |
| [localhost:3000](http://localhost:3000) | API gateway |

Browse the storefront or place an order, then select the captured request in BackendBhai. The Ops Console can add scenarios such as slow payments or a payment provider returning HTTP 503. Repeat the same action and compare which call slowed down or failed.

You can also check the stack from a terminal. The catalog call goes through the gateway to the catalog service.

```sh
curl http://localhost:4001/health
curl http://localhost:3000/api/catalog/products
curl "http://localhost:4001/api/v1/requests?limit=5"
```

Allow a few seconds for spans to arrive. In the dashboard, **total** is the elapsed time for a service in a trace and **self** estimates time outside its child spans. **Run Diagnostics** in the Replay Console sends a new request and compares it with the recorded one. Replaying an order can create another order.

Use the same project name and files when stopping the demo.

```sh
docker compose -p backendbhai-demo -f docker-compose.yml -f docker-compose.demo.yml down
```

## Monitor your own services

From the BackendBhai checkout, build the dashboard and start PostgreSQL, the OpenTelemetry Collector and the platform server. If the demo is running, stop it first to free the shared ports.

```sh
pnpm install
pnpm --filter devtools-ui build
docker compose up -d --build
```

| Address | Purpose |
| --- | --- |
| [localhost:4001](http://localhost:4001) | Dashboard, REST API and live updates |
| `http://localhost:4318` | Collector OTLP over HTTP |
| `localhost:4317` | Collector OTLP over gRPC |
| `localhost:5433` | PostgreSQL from the host |

Configure each service's OpenTelemetry exporter to send traces to a collector address it can reach. Give each instrumented service a distinct `service.name` and propagate trace context across calls. BackendBhai uses that context to link a client call to the receiving service when both ends report spans. Client spans can also identify external APIs, databases and caches through destination attributes.

For a Node.js service on the same host, install the inspector tarball, then run its CLI in export mode. Use the shell that matches your environment.

**PowerShell**

```powershell
$env:BACKENDBHAI_EMBEDDED = 'false'
$env:OTEL_EXPORTER_OTLP_ENDPOINT = 'http://localhost:4318'
$env:OTEL_SERVICE_NAME = 'my-service'
npx backendbhai npm run dev
```

**Bash**

```bash
export BACKENDBHAI_EMBEDDED=false
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_SERVICE_NAME=my-service
npx backendbhai npm run dev
```

Send traffic to the app, then open the dashboard on port 4001. A service on the same Compose network can use `http://otel-collector:4318` for OTLP/HTTP. The export example uses the collector's base URL. Set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` when supplying an exact traces URL.

The standalone API records observed endpoints and can import endpoints from an OpenAPI document. For replay, set `PRODUCT_BASE_URL` on `devtools-core` to an address the container can reach. The demo overlay shows how to set it for a gateway on the same network.

### Common checks

| Symptom | Check |
| --- | --- |
| The local graph shows a single node | Exercise a route that actually makes an outbound HTTP call through a supported Node.js client. Select that request in the sidebar. |
| The Inspector URL is missing | Check whether your shell sets an OTLP endpoint. Use `BACKENDBHAI_EMBEDDED=true` for a local session. |
| The Docker build reports a missing `dist` directory | Build `devtools-ui` first. For the demo, also build the packages under `apps/demo-store`. |
| The standalone dashboard is empty | Check `/health`, send an application request and verify that the exporter can reach the collector. Give each service a unique name. |
| `/health` returns HTTP 503 | Run `docker compose ps` and `docker compose logs postgres devtools-core`. Use the demo's project and file flags if you launched the demo. |

## Develop BackendBhai

Run these from the repository root after `pnpm install`.

```sh
pnpm --filter @backendbhai/instrument test
pnpm --filter @backendbhai/devtools-core test
pnpm --filter devtools-ui build
```

With the platform running on port 4001, run `pnpm --filter devtools-ui dev` to develop the dashboard at [localhost:5173](http://localhost:5173). Vite proxies API and WebSocket requests to the platform. To run the server from source, start PostgreSQL with `docker compose up -d postgres` and run `pnpm --filter @backendbhai/devtools-core dev`. Stop any existing platform server first so port 4001 is available.

| Directory | Contents |
| --- | --- |
| [packages/instrumentation](./packages/instrumentation) | Node.js launcher, request capture and OpenTelemetry export |
| [apps/devtools-ui](./apps/devtools-ui) | React dashboard, topology and replay interface |
| [apps/devtools-core](./apps/devtools-core) | Fastify server, OTLP ingest, API routes and PostgreSQL migrations |
| [apps/demo-store](./apps/demo-store) | ArrayMart storefront, Ops Console and demo backend services |
| [infrastructure](./infrastructure) | Collector configuration and database initialization |
| [contracts](./contracts) | API, telemetry, event and data model contracts |

### Standalone API quick reference

Use `http://localhost:4001` as the base URL.

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Server and database status |
| `GET /api/v1/requests` | Recent captured requests |
| `GET /api/v1/topology` | Observed services, dependency edges and aggregate timings |
| `GET /api/v1/traces/:traceId/path` | Services and downstream calls for one request |
| `GET /api/v1/traces/:traceId/waterfall` | Span timings and parent relationships |
| `GET /api/v1/discovery/endpoints` | Observed and imported endpoints |
| `POST /api/v1/replay` | Replay a request by trace ID |

See the [REST API contract](./contracts/API.md) and [telemetry contract](./contracts/TELEMETRY.md) for more detail.

## Project status

BackendBhai was built as a hackathon project. Contact the maintainers about licensing for production use.
