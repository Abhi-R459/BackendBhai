# BackendBhai Request Inspector

Inspect live HTTP requests to your local Node.js backend. BackendBhai starts the System Topology Graph on `127.0.0.1` and prints its URL. Select a request in the sidebar to see each downstream HTTP call, its caller, status and timing.

## Install from a local package

From your Node.js app directory, install the tarball from the BackendBhai checkout and wrap your usual start command.

```sh
npm install --save-dev "/path/to/BackendBhai/backendbhai-instrument-0.1.2.tgz"
npx backendbhai npm run dev
```

For a plain Node.js entry point, use `npx backendbhai node server.js`. Open the Inspector
URL printed in the terminal and send a request to your app on its usual port.

## Build a tarball from source

With the BackendBhai workspace dependencies installed, run:

```sh
cd packages/instrumentation
npm pack
```

From your Node.js app directory, install the generated tarball and wrap your usual start command:

```sh
npm install --save-dev /path/to/backendbhai-instrument-0.1.2.tgz
npx backendbhai node server.js
```

The inspector tracks incoming Node HTTP requests and their outgoing calls through `http`, `https`, and Undici (including `fetch`). Services sharing a session can be linked across loopback connections. Other destinations appear by host and port. Calls appear when response headers arrive or a connection fails. The session keeps the most recent 500 requests and up to 256 calls per request in memory. Capture includes paths and excludes query strings, headers, and bodies. Node.js 20 or newer is required.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `BACKENDBHAI_PORT` | Loopback port for the inspector | An available port |
| `BACKENDBHAI_SERVICE_NAME` | Service label in request details | Project package name |
| `BACKENDBHAI_EMBEDDED` | Select local inspection with `true` or OpenTelemetry export with `false` | Local when an OTLP endpoint is absent |

For an existing collector, set `BACKENDBHAI_EMBEDDED=false` and use `OTEL_EXPORTER_OTLP_ENDPOINT` for its base URL or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` for the exact traces URL. This mode uses the package's existing OpenTelemetry instrumentation.

You can also load `require('@backendbhai/instrument')` at the top of a CommonJS entry point. In local mode, this runs the inspector inside the app process. The CLI keeps the inspector in its own process for the lifetime of the wrapped command.

From a source checkout, run `npm test` in `packages/instrumentation` to build the package and exercise the CLI against a local HTTP fixture.
