import { describe, expect, it } from 'vitest';
import { formatDateTime, formatDuration } from '../../src/lib/time';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

describe('formatDateTime', () => {
	it('mostra no horário de Brasília, que é UTC-3', () => {
		expect(formatDateTime(Date.UTC(2026, 11, 8, 21, 39))).toBe('08/12 às 18:39');
	});

	it('vira o dia pelo horário de Brasília', () => {
		expect(formatDateTime(Date.UTC(2026, 11, 9, 2, 5))).toBe('08/12 às 23:05');
		expect(formatDateTime(Date.UTC(2026, 11, 9, 3, 0))).toBe('09/12 às 00:00');
	});
});

describe('formatDuration', () => {
	it.each([
		[30 * 1000, '1 min'],
		[45 * MINUTE, '45 min'],
		[3 * HOUR, '3 h'],
		[3 * HOUR + 20 * MINUTE, '3 h 20 min'],
		[24 * HOUR, '1 dia'],
		[2 * 24 * HOUR + 5 * HOUR + 40 * MINUTE, '2 dias e 5 h'],
	])('%i ms vira "%s"', (ms, text) => {
		expect(formatDuration(ms)).toBe(text);
	});
});
