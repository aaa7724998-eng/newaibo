import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOTEBOOK_MAX_CHARS, type GoldenScenario } from '../eval/rubric.js';

const SCENARIOS_DIR = path.resolve(process.cwd(), 'eval', 'scenarios');

describe('golden scenarios', () => {
  const files = fs
    .readdirSync(SCENARIOS_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort();

  it('has exactly 6 golden scenario files', () => {
    expect(files).toHaveLength(6);
  });

  it('validates schema, turn count, unique IDs, and notebook budget', () => {
    const ids = new Set<string>();
    for (const file of files) {
      const scenario = JSON.parse(
        fs.readFileSync(path.join(SCENARIOS_DIR, file), 'utf8'),
      ) as GoldenScenario;

      expect(ids.has(scenario.id)).toBe(false);
      ids.add(scenario.id);
      expect(file.startsWith(scenario.id)).toBe(true);
      expect(scenario.title.length).toBeGreaterThan(0);
      expect(scenario.goal.length).toBeGreaterThan(0);
      expect(scenario.turns).toBeGreaterThanOrEqual(4);
      expect(scenario.turns).toBeLessThanOrEqual(6);
      expect(scenario.initialNotebook.length).toBeLessThanOrEqual(NOTEBOOK_MAX_CHARS);
      expect(scenario.openingUserMessage.length).toBeGreaterThan(0);
      expect(scenario.simUserPersona.length).toBeGreaterThan(0);
      expect(scenario.keySignals.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('configures scenario 06 for mid-session notebook rewrite at turn 3', () => {
    const s6 = JSON.parse(
      fs.readFileSync(path.join(SCENARIOS_DIR, '06-live-memory-evolution.json'), 'utf8'),
    ) as GoldenScenario;

    expect(s6.turns).toBe(6);
    expect(s6.midSessionTriggerTurn).toBe(3);
    expect(s6.mustOverwriteFacts?.length).toBeGreaterThan(0);
    expect(s6.supersededFacts?.length).toBeGreaterThan(0);
  });
});
