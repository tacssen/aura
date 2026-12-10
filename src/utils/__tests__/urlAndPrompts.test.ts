import { describe, expect, it } from 'vitest';
import { buildCacheFriendlySystemPrompt } from '../urlAndPrompts';
import { DEFAULT_AURA_ROLE } from '../musePersona';
import type { AppSettings } from '../../types';

const baseSettings: AppSettings = {
  theme: 'system',
  fontSize: 'md',
  hapticsEnabled: true,
  userName: '',
  timeAwareEnabled: true,
  reduceMotion: false,
  activeProviderId: 'p1',
  activeRoleId: DEFAULT_AURA_ROLE.id,
  autoMemoryEnabled: true,
  backgroundProviderId: '',
  backgroundModelId: '',
  maxDailyBgCalls: 12,
  maxDailyBgTokens: 60000,
  autoCompressEnabled: true,
  enableWebTools: true,
  enableEmailTools: false,
  enableCalendarTools: true,
  voice: {
    ttsMode: 'offline',
    autoSpeakOnVoiceInput: true,
    sttProviderId: '',
    sttBaseUrl: '',
    sttModel: 'FunAudioLLM/SenseVoiceSmall',
    ttsProviderId: '',
    ttsBaseUrl: '',
    ttsModel: 'FunAudioLLM/CosyVoice2-0.5B',
    ttsVoice: 'FunAudioLLM/CosyVoice2-0.5B:anna'
  }
};

describe('buildCacheFriendlySystemPrompt', () => {
  it('injects structured anti-sycophancy, prose-first, and intellectual honesty instructions', () => {
    const prompt = buildCacheFriendlySystemPrompt({
      role: DEFAULT_AURA_ROLE,
      settings: baseSettings,
      enabledSkills: [],
      memories: [],
      summaries: [],
      currentQuery: '帮我分析一下方案'
    });

    expect(prompt).toContain('<system_instructions>');
    expect(prompt).toContain('反谄媚与直接切入');
    expect(prompt).toContain('自然段落优先，克制列表');
    expect(prompt).toContain('知之为知之');
    expect(prompt).toContain('编程与技术任务');
  });

  it('never leaks third-party trademarks or hallucination-prone artifacts tags', () => {
    const prompt = buildCacheFriendlySystemPrompt({
      role: DEFAULT_AURA_ROLE,
      settings: baseSettings,
      enabledSkills: [],
      memories: [],
      summaries: [],
      currentQuery: '写一个组件'
    });

    expect(prompt).not.toMatch(/<artifacts_info>/i);
    expect(prompt).not.toMatch(/\bAnthropic\b/i);
    expect(prompt).not.toMatch(/\bClaude\b/i);
  });

  it('keeps static prefix deterministic for prompt caching across identical inputs', () => {
    const first = buildCacheFriendlySystemPrompt({
      role: DEFAULT_AURA_ROLE,
      settings: baseSettings,
      enabledSkills: [],
      memories: [],
      summaries: [],
      currentQuery: '今天天气如何'
    });
    const second = buildCacheFriendlySystemPrompt({
      role: DEFAULT_AURA_ROLE,
      settings: baseSettings,
      enabledSkills: [],
      memories: [],
      summaries: [],
      currentQuery: '今天天气如何'
    });

    expect(first).toBe(second);
  });
});
