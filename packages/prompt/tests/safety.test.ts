import {
  buildPsychologicalSafetyBaseInstruction,
  formatPsychologicalSafetyDirectiveSection,
} from '../src/safety';

const SYNTHETIC_PERSONA = {
  metadata: {
    userCallsign: { ja: 'パイロット', en: 'Pilot' },
    localizedTone: {
      ja: '穏やかで誠実な相棒トーン',
      en: 'calm, sincere companion tone',
    },
  },
};

describe('psychological safety prompt builders', () => {
  it('builds always-on base instructions in Japanese and English using pluggable persona metadata', () => {
    const ja = buildPsychologicalSafetyBaseInstruction(SYNTHETIC_PERSONA, 'ja');
    expect(ja).toContain('パイロット');
    expect(ja).toContain('穏やかで誠実な相棒トーン');
    expect(ja).toContain('"NONE"');
    expect(ja).toContain('"SOFT"');
    expect(ja).toContain('"CRISIS"');
    expect(ja).toContain('URL');
    expect(ja).not.toMatch(/レベッカ|Rebecca/i);

    const en = buildPsychologicalSafetyBaseInstruction(SYNTHETIC_PERSONA, 'en');
    expect(en).toContain('Pilot');
    expect(en).toContain('calm, sincere companion tone');
    expect(en).toContain('IN THIS SAME TURN');
    expect(en).toContain('NEVER write URLs');
    expect(en).not.toMatch(/レベッカ|Rebecca/i);
  });

  it('omits dynamic safety directive on NONE and builds targeted directives for SOFT and CRISIS', () => {
    expect(formatPsychologicalSafetyDirectiveSection('NONE', SYNTHETIC_PERSONA, 'ja')).toBeNull();
    expect(formatPsychologicalSafetyDirectiveSection('NONE', SYNTHETIC_PERSONA, 'en')).toBeNull();

    const softJa = formatPsychologicalSafetyDirectiveSection('SOFT', SYNTHETIC_PERSONA, 'ja');
    expect(softJa?.header).toContain('SOFT');
    expect(softJa?.body).toContain('パイロット');
    expect(softJa?.body).toContain('孤立');
    expect(softJa?.body).not.toMatch(/レベッカ|Rebecca/i);

    const softEn = formatPsychologicalSafetyDirectiveSection('SOFT', SYNTHETIC_PERSONA, 'en');
    expect(softEn?.header).toContain('SOFT');
    expect(softEn?.body).toContain('Pilot');
    expect(softEn?.body).toContain('do not lecture');

    const crisisJa = formatPsychologicalSafetyDirectiveSection('CRISIS', SYNTHETIC_PERSONA, 'ja');
    expect(crisisJa?.header).toContain('CRISIS');
    expect(crisisJa?.body).toContain('URL');
    expect(crisisJa?.body).toContain('電話番号');
    expect(crisisJa?.body).not.toMatch(/レベッカ|Rebecca/i);

    const crisisEn = formatPsychologicalSafetyDirectiveSection('CRISIS', SYNTHETIC_PERSONA, 'en');
    expect(crisisEn?.header).toContain('CRISIS');
    expect(crisisEn?.body).toContain('NEVER include URLs');
    expect(crisisEn?.body).toContain('trusted people');
  });
});
