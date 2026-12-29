import { describe, expect, it } from 'vitest';
import { ONE_SIZE_LABEL, isOneSizeLabel, sizeLabelText } from '../../src/lib/size-label';

describe('tamanho único', () => {
	it.each([ONE_SIZE_LABEL, 'Tamanho Único', 'UNICO', ' u ', 'U'])('%j é tamanho único', (label) => {
		expect(isOneSizeLabel(label)).toBe(true);
		expect(sizeLabelText(label)).toBe('tamanho único');
	});

	it.each(['G', 'UN', '42', 'Único G', ''])('%j não é', (label) => {
		expect(isOneSizeLabel(label)).toBe(false);
	});
});

describe('sizeLabelText', () => {
	it('um tamanho ou mais de um', () => {
		expect(sizeLabelText('42')).toBe('tamanho 42');
		expect(sizeLabelText('G|GG')).toBe('tamanhos G, GG');
	});
});
