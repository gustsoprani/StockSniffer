/**
 * Uma fonte pode vigiar mais de um tamanho da mesma página. Eles ficam juntos
 * na coluna `size_label`, separados por "|", que não aparece em rótulo de
 * tamanho (a vírgula aparece, como em "38,5"). Fonte antiga, de um tamanho,
 * continua valendo sem mudança.
 */
const SEPARATOR = '|';

export function splitSizeLabel(sizeLabel: string): string[] {
	return sizeLabel.split(SEPARATOR);
}

export function joinSizeLabels(labels: readonly string[]): string {
	return labels.join(SEPARATOR);
}

/** "tamanho GG" ou "tamanhos GG, XG", para as mensagens. */
export function sizeLabelText(sizeLabel: string): string {
	const labels = splitSizeLabel(sizeLabel);
	return labels.length === 1 ? `tamanho ${labels[0]}` : `tamanhos ${labels.join(', ')}`;
}
