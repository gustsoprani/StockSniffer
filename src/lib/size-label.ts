/**
 * Uma fonte pode vigiar mais de um tamanho da mesma página. Eles ficam juntos
 * na coluna `size_label`, separados por "|", que não aparece em rótulo de
 * tamanho (a vírgula aparece, como em "38,5"). Fonte antiga, de um tamanho,
 * continua valendo sem mudança.
 */
const SEPARATOR = '|';

/** Nomes que as lojas dão à opção de tamanho. */
const SIZE_OPTION = /^(tamanho|tam\.?|size|numera[cç][aã]o|medida)$/i;

/** Diz se a opção do produto ("Tamanho", "Numeração", "Medida"...) é a de tamanho. */
export function isSizeOption(name: string): boolean {
	return SIZE_OPTION.test(name.trim());
}

export function splitSizeLabel(sizeLabel: string): string[] {
	return sizeLabel.split(SEPARATOR);
}

/** O mesmo tamanho, sem diferenciar maiúsculas nem espaços nas pontas. */
export function sameSizeLabel(a: string, b: string): boolean {
	return a.trim().toUpperCase() === b.trim().toUpperCase();
}

export function joinSizeLabels(labels: readonly string[]): string {
	return labels.join(SEPARATOR);
}

/** "tamanho GG" ou "tamanhos GG, XG", para as mensagens. */
export function sizeLabelText(sizeLabel: string): string {
	const labels = splitSizeLabel(sizeLabel);
	return labels.length === 1 ? `tamanho ${labels[0]}` : `tamanhos ${labels.join(', ')}`;
}
