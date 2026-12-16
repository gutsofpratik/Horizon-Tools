# Horizon Tools

Run Horizon’s coding tools from an MCP-compatible AI client. The package forwards tool calls to the Horizon Rust harness, so tools use Horizon’s repository checks, edit journal, and command approval flow. Your AI client chooses which tools to call. A separate model is only needed if you enable `delegate`.

Horizon implements 48 tools. This server defaults to ten read and inspection tools. The host operator can enable a list of Horizon tool names or the full catalog. Optional tools may require an installed runtime or an operator configuration. [Horizon tool catalog](https://github.com/gutsofpratik/horizon/blob/main/docs/TOOL_CATALOG.md)

## Install

Use Node.js 22 or later, Git, and stable Rust with a native C compiler. Build the matching harness once, then download the npm archive from the [GitHub release](https://github.com/gutsofpratik/Horizon-Tools/releases/tag/v0.1.0) and install it locally.

```sh
cargo install --locked --git https://github.com/gutsofpratik/horizon.git --rev 5f63a619a336c9af13559f12a26595c3458d2c04 horizon-harness
npm install -g ./horizon-tools-0.1.0.tgz
```

Place the harness on `PATH` or set `HORIZON_HARNESS_BIN` to its executable path. On Windows the executable is `horizon-harness.exe`.

## Connect a local AI client

Add a stdio server in your client’s MCP settings. Adjust the directory to your repository.

```json
{
  "mcpServers": {
    "horizon": {
      "command": "horizon-tools",
      "args": ["stdio"],
      "env": {
        "HORIZON_MCP_WORKSPACE": "/absolute/path/to/repo"
      }
    }
  }
}
```

## Host a remote server

Run the package on a machine with access to the repository. This example binds to loopback for an HTTPS reverse proxy on that machine. Store the generated token in the service’s secret store and in the MCP client.

```sh
export HORIZON_MCP_WORKSPACE=/srv/horizon/project
export HORIZON_MCP_STATE_DIR=/var/lib/horizon-tools
export HORIZON_MCP_ALLOWED_HOSTS=tools.example.com
export HORIZON_MCP_TOKEN="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
horizon-tools http
```

Set your client’s Streamable HTTP URL to `https://tools.example.com/mcp` and its authorization header to `Authorization: Bearer <token>`. Configure the reverse proxy to send the matching hostname and forward the authorization header. Clients must support custom bearer headers for a direct remote connection. Run the server as an unprivileged account with access to the chosen workspace and its separate state directory. Give each separate trust boundary its own instance, token, and workspace.

The included [Dockerfile](Dockerfile) builds the pinned harness and runs the server as a non-root user. Mount a repository at `/workspace`, give that user access to a named volume mounted at `/state`, and supply the token with your container’s secret configuration.

| Setting | Purpose |
| --- | --- |
| `HORIZON_MCP_WORKSPACE` | One repository chosen by the operator. Required. |
| `HORIZON_MCP_STATE_DIR` | Database and local approvals directory. Defaults to `~/.horizon-tools`. Use a separate directory for each instance. |
| `HORIZON_MCP_TOOLS` | Comma-separated Horizon tool names, or `all`. |
| `HORIZON_MCP_HOST`, `HORIZON_MCP_PORT` | HTTP listener. Defaults to `127.0.0.1:8787`. |
| `HORIZON_MCP_ALLOWED_HOSTS` | Comma-separated hostnames without ports. Defaults to loopback hostnames. |
| `HORIZON_MCP_ALLOWED_ORIGINS` | Explicit browser origins, including the scheme and any port. |
| `HORIZON_MCP_TOOL_CONFIG`, `HORIZON_MCP_LSP_CONFIG` | Horizon operator configuration files for the optional tool and language-server integrations. |
| `HORIZON_MCP_MODEL_URL`, `HORIZON_MCP_MODEL` | Optional loopback OpenAI-compatible endpoint and model ID for delegation. |

To enable a focused set of coding operations, set `HORIZON_MCP_TOOLS=read,search,inspect,write,patch,verify`. A tool such as `write` can modify the mounted workspace when enabled. Keep the mount read-only for inspection-only deployments.

### Approve commands

For Horizon tools that request approval, run these commands on the host as the same service account, with the same state directory. The list shows the exact request. An unanswered request expires.

```sh
horizon-tools approvals
horizon-tools approve <id>
horizon-tools deny <id>
```

## Verify a checkout

```sh
npm ci
HORIZON_TEST_HARNESS=/absolute/path/to/horizon-harness npm test
```

The integration test uses a temporary repository and covers authentication, the tool allowlist, workspace paths, writes, and approval delivery.
