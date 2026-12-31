/**
 * Uma fonte pode vigiar mais de um tamanho da mesma página. Eles ficam juntos
 * na coluna `size_label`, separados por "|", que não aparece em rótulo de
 * tamanho (a vírgula aparece, como em "38,5"). Fonte antiga, de um tamanho,
 * continua valendo sem mudança.
 */
const SEPARATOR = '|';

/** Nomes que as lojas dão à opção de tamanho. */
const SIZE_OPTION = /^(tamanhos?|tam\.?|size|numera[cç][aã]o|n[uú]mero|medida)$/i;

/** Diz se a opção do produto ("Tamanho", "Numeração", "Número"...) é a de tamanho. */
export function isSizeOption(name: string): boolean {
	return SIZE_OPTION.test(name.trim());
}

/** Tamanho dado a uma peça que a loja vende sem opção de tamanho, como um boné. */
export const ONE_SIZE_LABEL = 'Único';

/** Diz se o rótulo é o de uma peça de tamanho único: o nosso, ou os que as lojas usam ("Tamanho Único", "U"). */
export function isOneSizeLabel(label: string): boolean {
	return /^(?:(?:tamanho )?[uú]nico|u)$/i.test(label.trim());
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
	if (labels.length === 1 && isOneSizeLabel(labels[0])) return 'tamanho único';
	return labels.length === 1 ? `tamanho ${labels[0]}` : `tamanhos ${labels.join(', ')}`;
}
