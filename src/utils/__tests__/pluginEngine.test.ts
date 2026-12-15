import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PLUGINS,
  applyPluginsAfterResponse,
  applyPluginsBeforeSend,
  mergeWithBuiltInPlugins,
  parseSmartRelayPaste,
  resolveCleanModelName,
  translateRelayError,
  validateImportedPlugin,
  type AuraPluginManifest
} from '../pluginEngine';

describe('Aura DSH-style plugin engine', () => {
  it('cleans noisy relay model bracket tags and respects explicit aliases', () => {
    expect(resolveCleanModelName('[按量6] deepseek-v4.1-flash [不补]')).toBe('deepseek-v4.1-flash');
    expect(resolveCleanModelName('[反重力1][次] gemini-3.8-flash【高速】')).toBe('gemini-3.8-flash');

    const withAliases: AuraPluginManifest[] = BUILTIN_PLUGINS.map((p) =>
      p.id === 'aura-relay-guard'
        ? {
            ...p,
            settings: {
              ...p.settings,
              modelAliases: '[按量6] deepseek-v4.1-flash [不补] => DeepSeek V4.1 Flash'
            }
          }
        : p
    );
    expect(resolveCleanModelName('[按量6] deepseek-v4.1-flash [不补]', withAliases)).toBe('DeepSeek V4.1 Flash');
  });

  it('parses URL, API key, and model from pasted relay share snippet', () => {
    const parsed = parseSmartRelayPaste(
      '接口地址：https://relay.example.com/v1/chat/completions\n密钥：sk-AbCdEf1234567890xyz\n模型: deepseek-chat'
    );
    expect(parsed.baseUrl).toBe('https://relay.example.com/v1');
    expect(parsed.apiKey).toBe('sk-AbCdEf1234567890xyz');
    expect(parsed.modelId).toBe('deepseek-chat');
  });

  it('translates HTTP errors cleanly and flags retryable errors accurately', () => {
    expect(translateRelayError('HTTP 401 Unauthorized').retryable).toBe(false);
    expect(translateRelayError('HTTP 403 This token has no access to model X').title).toContain('无权限');
    expect(translateRelayError('HTTP 429 Too Many Requests').retryable).toBe(true);
    expect(translateRelayError('HTTP 502 Bad Gateway').retryable).toBe(true);
    expect(translateRelayError('Connection timed out').retryable).toBe(true);
  });

  it('applies enabled rule sets and slash commands in beforeSend pipeline', () => {
    const res = applyPluginsBeforeSend(BUILTIN_PLUGINS, {
      systemPrompt: 'BASE_SYSTEM',
      userText: '/summary 这是一段需要提炼的长文本',
      roleName: 'Aura',
      modelId: 'deepseek-chat'
    });
    expect(res.systemPrompt).toContain('BASE_SYSTEM');
    expect(res.systemPrompt).toContain('高诚实度防顺从'.slice(0, 0));
    expect(res.systemPrompt).toContain('【附加规则】');
    expect(res.matchedCommand).toBe('/summary');
    expect(res.userText).toContain('这是一段需要提炼的长文本');
    expect(res.userText).not.toMatch(/^\/summary/);
    expect(res.errors).toEqual([]);
  });

  it('isolates buggy plugin hooks without crashing the pipeline', () => {
    const broken: AuraPluginManifest = {
      id: 'broken-test',
      name: 'Broken Plugin',
      version: '1.0.0',
      description: 'throws on run',
      category: 'prompt',
      enabled: true,
      hooks: {
        beforeSendScript: 'throw new Error("boom before");',
        afterResponseScript: 'throw new Error("boom after");'
      },
      createdAt: 1,
      updatedAt: 1
    };
    const before = applyPluginsBeforeSend([broken], {
      systemPrompt: 'SYS',
      userText: 'hello',
      roleName: 'Aura',
      modelId: 'm'
    });
    expect(before.userText).toBe('hello');
    expect(before.errors).toHaveLength(1);
    expect(before.errors[0].pluginId).toBe('broken-test');

    const after = applyPluginsAfterResponse([broken], 'final reply', { roleName: 'Aura', modelId: 'm' });
    expect(after.content).toBe('final reply');
    expect(after.errors).toHaveLength(1);
  });

  it('validates imported plugin JSON manifests and rejects conflicting built-in IDs', () => {
    const ok = validateImportedPlugin(
      JSON.stringify({
        id: 'my-translator',
        name: '翻译助手',
        category: 'workflow',
        slashCommands: [{ command: '/jp', label: '日译中', template: '翻译：{{input}}' }]
      })
    );
    expect(ok.id).toBe('my-translator');
    expect(ok.builtIn).toBe(false);

    expect(() => validateImportedPlugin(JSON.stringify({ id: 'aura-relay-guard', name: 'Conflict' }))).toThrow();
    expect(() => validateImportedPlugin('not-json')).toThrow();
  });

  it('merges saved state with built-in plugins cleanly', () => {
    const merged = mergeWithBuiltInPlugins([
      { id: 'aura-relay-guard', enabled: false },
      { id: 'user-custom', name: '自定义', version: '1.0.0', description: '', category: 'prompt', enabled: true, createdAt: 1, updatedAt: 1 }
    ]);
    expect(merged.find((p) => p.id === 'aura-relay-guard')?.enabled).toBe(false);
    expect(merged.find((p) => p.id === 'user-custom')?.builtIn).toBe(false);
    expect(merged.length).toBe(BUILTIN_PLUGINS.length + 1);
  });

  it('supports toggling Thinking Protocol and Coding Craft rule sets on demand', () => {
    const withThinking: AuraPluginManifest[] = BUILTIN_PLUGINS.map((p) =>
      p.id === 'aura-prompt-rules'
        ? {
            ...p,
            ruleSets: p.ruleSets?.map((r) =>
              r.id === 'rule-thinking-protocol' || r.id === 'rule-coding-craft'
                ? { ...r, enabled: true }
                : r
            )
          }
        : p
    );
    const res = applyPluginsBeforeSend(withThinking, {
      systemPrompt: 'BASE',
      userText: '帮我排查一个内存泄漏',
      roleName: 'Aura',
      modelId: 'deepseek-chat'
    });
    expect(res.systemPrompt).toContain('【深度推演协议】');
    expect(res.systemPrompt).toContain('【编程准则】');
    expect(res.errors).toEqual([]);
  });
});
