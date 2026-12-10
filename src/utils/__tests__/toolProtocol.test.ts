import { describe, expect, it } from 'vitest';
import { chooseToolMode, scanToolText, validateToolCalls } from '../toolProtocol';
import type { ProviderConfig } from '../../types';

const sampleProvider: ProviderConfig = {
  id: 'p1',
  name: 'Relay',
  protocol: 'openai_compat',
  baseUrl: 'https://relay.example.com/v1',
  modelId: 'deepseek-chat',
  temperatureEnabled: false,
  temperature: 0.7
};

const sampleTools = [
  { type: 'function', function: { name: 'web_search', description: 'search', parameters: { type: 'object' } } }
];

describe('toolProtocol reliability', () => {
  it('forces prompt tool mode when images are attached to avoid relay hangs', () => {
    const official: ProviderConfig = { ...sampleProvider, baseUrl: 'https://api.openai.com/v1' };
    expect(chooseToolMode(official, [{ role: 'user', content: 'hi' }], sampleTools)).toBe('native');
    expect(
      chooseToolMode(official, [{ role: 'user', content: 'look', imageRelPaths: ['a.jpg'] }], sampleTools)
    ).toBe('prompt');
  });

  it('extracts <aura_tool> payloads cleanly and hides partial tool tags while streaming', () => {
    const complete = scanToolText('好的，我帮你查一下。<aura_tool>{"name":"web_search","arguments":{"query":"天气"}}</aura_tool>', true);
    expect(complete.content).toBe('好的，我帮你查一下。');
    expect(complete.payloads).toHaveLength(1);
    const valid = validateToolCalls(complete.payloads, sampleTools);
    expect(valid[0]?.name).toBe('web_search');

    const streamingPartial = scanToolText('我来查一下 <aura_tool>{"name":"web_', false);
    expect(streamingPartial.content).toBe('我来查一下');
    expect(streamingPartial.hasToolText).toBe(true);
  });
});
