import { parseStatusToken } from '@/utils/status-token';

const CHARGE_STATES = {
  C: 'charging',
  N: 'not_charging',
  F: 'full_estimated',
  U: 'unknown',
  X: 'unsupported',
} as const;

export type BatteryStatus = {
  supported: boolean;
  voltage_mv: number | null;
  level_pct: number | null;
  charge_state: (typeof CHARGE_STATES)[keyof typeof CHARGE_STATES];
};

function integerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** Validate both HTTP snapshots and decoded canonical tokens with the same rules. */
export function parseBatteryObject(input: unknown): BatteryStatus | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const fields = ['supported', 'voltage_mv', 'level_pct', 'charge_state'];
  if (Object.keys(input).length !== fields.length || !fields.every((key) => key in input)) {
    return null;
  }
  const value = input as Record<string, unknown>;
  const { supported, voltage_mv, level_pct, charge_state } = value;
  if (
    typeof supported !== 'boolean' ||
    !Object.values(CHARGE_STATES).includes(charge_state as BatteryStatus['charge_state'])
  )
    return null;
  if (supported !== (charge_state !== 'unsupported')) return null;
  const bothNull = voltage_mv === null && level_pct === null;
  const bothNumeric = integerIn(voltage_mv, 2500, 4500) && integerIn(level_pct, 0, 100);
  const validValues =
    charge_state === 'unsupported'
      ? bothNull
      : charge_state === 'unknown'
        ? bothNull || bothNumeric
        : bothNumeric;
  if (!validValues) return null;
  return {
    supported,
    voltage_mv: voltage_mv as number | null,
    level_pct: level_pct as number | null,
    charge_state: charge_state as BatteryStatus['charge_state'],
  };
}

export function parseBatteryToken(raw: string): BatteryStatus | null {
  const { token, arg } = parseStatusToken(raw);
  if (
    token !== 'BATTERY' ||
    arg === undefined ||
    !/^(?:-1|[0-9]+),(?:-1|[0-9]+),[CNFUX]$/.test(arg)
  ) {
    return null;
  }
  // The explicit whitespace guard also rejects JavaScript regex `$` matching before a final newline.
  if (/\s/.test(arg)) return null;
  const [mv, pct, code] = arg.split(',');
  return parseBatteryObject({
    supported: code !== 'X',
    voltage_mv: mv === '-1' ? null : Number(mv),
    level_pct: pct === '-1' ? null : Number(pct),
    charge_state: CHARGE_STATES[code as keyof typeof CHARGE_STATES],
  });
}
