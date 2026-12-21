import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { EVIDENCE_SCHEMA, RESULT_SCHEMA, SIMILARITY_SCHEMA } from '../supabase/functions/outfit-sync/chat-contract.mjs';

const WINDOWS = process.platform === 'win32';
const PREFERRED_GPT = 'gpt-6.2-sol';
const PREFERRED_GEMINI = /gemini[\s_-]*4[\s_-]*hydrogen/i;
const OUTPUT_LIMIT = 512 * 1024;
/** 搜尋結果的摘要會一起寫進事件流。 */
const SEARCH_OUTPUT_LIMIT = 8 * 1024 * 1024;
const RUNTIME_ENV = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|USERPROFILE|HOME|USER|LOGNAME|USERNAME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TMP|TEMP|TMPDIR|LANG|LC_ALL|XDG_(CONFIG|DATA|CACHE)_HOME|SSL_CERT_FILE)$/i;

export class WorkerError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function start(executable, args, directory, signal, extraEnv = {}) {
  signal.throwIfAborted();
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => RUNTIME_ENV.test(name)));
  const child = spawn(executable, args, {
    cwd: directory, env: { ...env, ...extraEnv }, detached: !WINDOWS,
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: false,
  });
  let stopping = false;
  const stop = () => {
    if (stopping || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
    stopping = true;
    if (WINDOWS) {
      const taskkill = spawn(join(process.env.SystemRoot || 'C:/Windows', 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      taskkill.on('error', () => child.kill());
      taskkill.on('exit', (code) => { if (code) child.kill(); });
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
    }
  };
  signal.addEventListener('abort', stop, { once: true });
  child.stdin.on('error', () => stop());
  child.once('close', () => signal.removeEventListener('abort', stop));
  return { child, stop };
}

function capture(stream, stop, limit = OUTPUT_LIMIT) {
  let value = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    value += chunk;
    if (value.length > limit) stop();
  });
  return () => value.slice(0, limit);
}

/** Codex 事件流裡這次搜尋真的回傳或打開過的網址。 */
export function searchedUrls(events) {
  const urls = new Set();
  for (const line of events.split('\n')) {
    let item;
    try { item = JSON.parse(line).item; } catch { continue; }
    if (item?.type !== 'web_search') continue;
    for (const { url } of [item.action ?? {}, ...(Array.isArray(item.results) ? item.results : [])]) {
      if (typeof url === 'string') urls.add(url);
    }
  }
  return urls;
}

function failure(diagnostics) {
  if (/not logged in|not authenticated|authentication required|please sign in|unauthorized|\b401\b/i.test(diagnostics)) {
    return new WorkerError('cli_auth');
  }
  if (/model.{0,110}(?:not supported|not available|does not exist|not found)|(?:unknown|unsupported) model/i.test(diagnostics)) {
    return new WorkerError('model_unavailable');
  }
  if (/context length|too many images|request too large|context window|payload too large/i.test(diagnostics)) {
    return new WorkerError('photo_limit');
  }
  return new WorkerError('model_failed');
}

function parseResult(answer) {
  try {
    return JSON.parse(answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
  } catch {
    throw new WorkerError('model_invalid');
  }
}

async function codex(prompt, images, directory, signal, model, search = false) {
  const schema = join(directory, 'result.schema.json');
  const result = join(directory, 'result.json');
  await writeFile(schema, JSON.stringify(search ? EVIDENCE_SCHEMA : RESULT_SCHEMA), { flag: 'wx' });
  const send = async (selected) => {
    const args = [
      '--ask-for-approval', 'never', 'exec', '--ephemeral', '--sandbox', 'read-only',
      '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--json',
      '--disable', 'shell_tool', '--disable', 'multi_agent', '--disable', 'plugins',
      '--disable', 'browser_use', '--disable', 'computer_use', '--disable', 'image_generation',
      '-c', search ? 'web_search="live"' : 'web_search="disabled"',
      '-c', search ? 'model_reasoning_effort="medium"' : 'model_reasoning_effort="high"',
      ...(selected ? ['--model', selected] : []),
      '--output-schema', schema, '-o', result,
      ...images.flatMap(({ name }) => ['--image', name]), '--', '-',
    ];
    const { child, stop } = start(process.env.OUTFIT_CODEX_PATH || 'codex', args, directory, signal,
      process.env.OUTFIT_CODEX_HOME ? { CODEX_HOME: process.env.OUTFIT_CODEX_HOME } : {});
    const stdout = capture(child.stdout, stop, search ? SEARCH_OUTPUT_LIMIT : OUTPUT_LIMIT);
    const stderr = capture(child.stderr, stop);
    const closed = once(child, 'close');
    child.stdin.end(prompt, 'utf8');
    const [exit] = await closed.catch((error) => {
      throw new WorkerError(error.code === 'ENOENT' ? 'cli_missing' : 'model_failed');
    });
    signal.throwIfAborted();
    if (exit !== 0) throw failure(stderr() + '\n' + stdout());
    const message = await readFile(result, 'utf8').catch(() => '');
    return {
      result: parseResult(message), modelName: selected || 'Codex 預設（' + (search ? 'Medium' : 'High') + '）',
      ...(search ? { seen: searchedUrls(stdout()) } : {}),
    };
  };
  try {
    return await send(model);
  } catch (error) {
    if (error.code !== 'model_unavailable') throw error;
    // A failed CLI can leave a partial output file.
    await writeFile(result, '');
    return send('');
  }
}

async function gemini(prompt, images, directory, signal, similarity) {
  const args = ['acp', '--disable-telemetry', '--include-default-customizations=false',
    '--gemini-dir', directory, '--app-data-dir', 'agy-state', '--log-file', join(directory, 'antigravity.log')];
  const { child, stop } = start(process.env.OUTFIT_AGY_PATH || 'agy', args, directory, signal);
  const stderr = capture(child.stderr, stop);
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let sequence = 0;
  let answer = '';
  let sessionId;
  let closedError;
  const closed = new Promise((resolve) => child.once('close', resolve));
  const failPending = (error) => {
    closedError = error;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  child.on('error', (error) => failPending(new WorkerError(error.code === 'ENOENT' ? 'cli_missing' : 'model_failed')));
  child.once('close', () => failPending(signal.aborted ? signal.reason : failure(stderr())));
  const send = (payload) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n', 'utf8');
  const call = (method, params) => new Promise((resolve, reject) => {
    if (closedError) return reject(closedError);
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method === 'session/update') {
      const update = message.params?.update;
      if (message.params?.sessionId === sessionId && update?.sessionUpdate === 'agent_message_chunk' &&
          update.content?.type === 'text') answer += update.content.text;
      // This session receives all needed input inline. Cancel any model tool use.
      if (update?.sessionUpdate === 'tool_call' || answer.length > OUTPUT_LIMIT) {
        failPending(new WorkerError('model_invalid'));
        stop();
      }
      return;
    }
    if (message.method && Object.hasOwn(message, 'id')) {
      if (message.method === 'session/request_permission') {
        send({ id: message.id, result: { outcome: { outcome: 'cancelled' } } });
      } else {
        send({ id: message.id, error: { code: -32601, message: 'Unsupported client method' } });
      }
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) {
      request.reject(message.error.code === -32000 ? new WorkerError('cli_auth') : failure(message.error.message));
    } else request.resolve(message.result);
  });
  try {
    const hello = await call('initialize', {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'outfit', version: '1' },
    });
    const session = await call('session/new', { cwd: directory, mcpServers: [] });
    sessionId = session.sessionId;
    if (!sessionId || (images.length && hello.agentCapabilities?.promptCapabilities?.image !== true)) {
      throw new WorkerError('model_failed');
    }
    const set = async (option, value) => {
      if (!value) throw new WorkerError('model_unavailable');
      if (option.currentValue === value) return session.configOptions;
      return (await call('session/set_config_option', { sessionId, configId: option.id, value })).configOptions;
    };
    const options = session.configOptions ?? [];
    const mode = options.find((entry) => entry.id === 'mode');
    if (mode) await set(mode, 'default');
    const model = options.find((entry) => entry.id === 'model');
    if (!model) throw new WorkerError('model_unavailable');
    const requested = similarity ? undefined : process.env.OUTFIT_GEMINI_MODEL;
    const effort = similarity ? 'medium' : 'high';
    const namedEffort = new RegExp('\\b' + effort + '\\b', 'i');
    const matching = model.options.filter((entry) => requested
      ? [entry.value, entry.name].includes(requested)
      : PREFERRED_GEMINI.test(entry.value + ' ' + entry.name));
    const choice = similarity
      ? matching.find((entry) => namedEffort.test(entry.name)) ?? matching[0]
      : matching[0] ?? model.options.find((entry) => entry.value === model.currentValue);
    if (!choice) throw new WorkerError('model_unavailable');
    const configured = await set(model, choice.value);
    const thought = configured?.find((entry) => entry.id === 'thought_level');
    if (thought) {
      const level = thought.options.find((entry) => [entry.value, entry.name].some((value) => value?.toLowerCase() === effort));
      const saved = await set(thought, level?.value);
      if (similarity && saved?.find((entry) => entry.id === thought.id)?.currentValue !== level.value) {
        throw new WorkerError('model_unavailable');
      }
    } else if (!namedEffort.test(choice.name)) {
      throw new WorkerError('model_unavailable');
    }
    const content = [{ type: 'text', text: prompt + '\n請輸出唯一的 JSON 物件，格式：' +
      JSON.stringify(similarity ? SIMILARITY_SCHEMA : RESULT_SCHEMA) }];
    for (const image of images) {
      content.push({ type: 'image', mimeType: image.mimeType, data: image.bytes.toString('base64') });
    }
    const result = await call('session/prompt', { sessionId, prompt: content });
    if (result.stopReason !== 'end_turn') throw new WorkerError('model_failed');
    return { result: parseResult(answer), modelName: similarity ? 'Gemini 4 Hydrogen (Medium)' : choice.name ?? choice.value };
  } finally {
    lines.close();
    child.stdin.end();
    stop();
    await closed;
  }
}

export async function runProvider(model, prompt, images, directory, signal) {
  try {
    if (model === 'gpt' || model === 'research') {
      return await codex(prompt, images, directory, signal, process.env.OUTFIT_GPT_MODEL || PREFERRED_GPT, model === 'research');
    }
    if (model === 'gemini' || model === 'similarity') return await gemini(prompt, images, directory, signal, model === 'similarity');
    throw new WorkerError('model_unavailable');
  } catch (error) {
    if (signal.aborted) throw new WorkerError(signal.reason?.name === 'TimeoutError' ? 'model_timeout' : 'lease');
    throw error;
  }
}
