import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { awaitDecision } from './approval.mjs';

const rpcTimeout = 15 * 60_000;

export class HorizonHarness {
  #child;
  #pending = new Map();
  #counter = 0;
  #error;
  #approvalDirectory;
  #approval;
  #active = false;
  #runId;
  #toolSignal;

  constructor(config) {
    const args = ['--mcp-workspace', config.workspace, '--data-dir', config.state];
    if (config.modelUrl) args.push('--url', config.modelUrl, '--model', config.model);
    if (config.toolConfig) args.push('--tool-config', config.toolConfig);
    if (config.lspConfig) args.push('--lsp-config', config.lspConfig);
    this.#approvalDirectory = config.approvalDirectory;
    const env = { ...process.env, HORIZON_ORCHESTRATOR: 'native' };
    delete env.HORIZON_MCP_TOKEN;
    this.#child = spawn(config.binary, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true, env });
    createInterface({ input: this.#child.stdout }).on('line', line => this.#onLine(line));
    this.#child.on('error', error => this.#stop(error));
    this.#child.stdin.on('error', error => this.#stop(error));
    this.#child.on('exit', (code, signal) => this.#stop(new Error(`Horizon harness exited (${code ?? signal})`)));
  }

  #stop(error) {
    this.#error ??= error;
    this.#approval?.abort();
    for (const pending of this.#pending.values()) pending.reject(error);
  }

  #onLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.#stop(new Error('Horizon returned invalid JSON-RPC output'));
      return;
    }
    const rpc = this.#pending.get(message.id);
    if (rpc) {
      if (message.error) rpc.reject(new Error(message.error.message));
      else rpc.resolve(message.result);
      return;
    }
    if (message.method !== 'run.event' || message.params.run_id !== this.#runId) return;
    if (message.params.type === 'approval.requested') void this.#authorize();
    if (message.params.type === 'approval.resolved') this.#approval?.abort();
  }

  async #authorize() {
    const controller = new AbortController();
    this.#approval?.abort();
    this.#approval = controller;
    try {
      const approval = await this.request('run.approval', { run_id: this.#runId });
      if (!approval || controller.signal.aborted) return;
      let allow = false;
      try {
        if (!this.#toolSignal?.aborted) {
          allow = await awaitDecision(this.#approvalDirectory, approval, controller.signal);
        }
      } catch (error) {
        if (error.name !== 'AbortError') process.stderr.write(`Horizon approval failed: ${error.message}\n`);
      }
      if (controller.signal.aborted && !this.#toolSignal?.aborted) return;
      await this.request('run.approve', { run_id: this.#runId, approval_id: approval.id, allow });
    } catch (error) {
      if (!controller.signal.aborted) process.stderr.write(`Horizon approval failed: ${error.message}\n`);
    } finally {
      if (this.#approval === controller) this.#approval = undefined;
    }
  }

  request(method, params, timeoutMs = 15_000) {
    if (this.#error) return Promise.reject(this.#error);
    const id = ++this.#counter;
    return new Promise((resolve, reject) => {
      const done = callback => value => {
        clearTimeout(timer);
        this.#pending.delete(id);
        callback(value);
      };
      const timer = setTimeout(() => done(reject)(new Error(`Horizon timed out in ${method}`)), timeoutMs);
      this.#pending.set(id, { resolve: done(resolve), reject: done(reject) });
      this.#child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async schemas() {
    const { tools, run_id: runId } = await this.request('tools.schemas', {});
    this.#runId = runId;
    return tools.map(entry => ({
      name: entry.function.name,
      description: entry.function.description,
      inputSchema: entry.function.parameters,
    }));
  }

  async invoke(name, args, signal) {
    if (this.#active) throw new Error('A Horizon tool is already running');
    if (signal?.aborted) throw new Error('The tool request was cancelled');
    this.#active = true;
    this.#toolSignal = signal;
    const cancel = () => this.#approval?.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      return await this.request('tools.invoke', { name, arguments: args }, rpcTimeout);
    } finally {
      signal?.removeEventListener('abort', cancel);
      this.#toolSignal = undefined;
      this.#active = false;
    }
  }

  async close() {
    this.#child.stdin.end();
    if (this.#child.exitCode !== null || this.#child.signalCode !== null || !this.#child.pid) return;
    await new Promise(resolve => {
      const force = setTimeout(() => this.#child.kill(), 6000);
      this.#child.once('close', () => {
        clearTimeout(force);
        resolve();
      });
    });
  }
}
