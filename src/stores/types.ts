/**
 * Contrato dos módulos de loja. Cada loja (ou plataforma) tem um módulo que
 * sabe reconhecer a página de produto e extrair preço e estoque dela.
 */

/** Uma página buscada por fetchPage (Etapa 3). */
export interface FetchedPage {
	requestedUrl: string;
	/** URL depois dos redirecionamentos. */
	finalUrl: string;
	status: number;
	headers: Headers;
	html: string;
}

export interface SizeState {
	/** Rótulo como a loja mostra: "42", "M". */
	label: string;
	available: boolean;
	/** Quantidade exata, quando a loja expõe. */
	stock?: number;
	variantId?: string;
	/**
	 * Preços deste tamanho, quando a loja cobra diferente por tamanho. Com
	 * `priceCents`, os três valem no lugar dos do produto para quem monitora o tamanho.
	 */
	priceCents?: number;
	pixPriceCents?: number;
	listPriceCents?: number;
}

export interface ProductSnapshot {
	title: string;
	/** Preço de vitrine (cartão), em centavos. */
	priceCents: number;
	pixPriceCents?: number;
	/** Preço "De:", quando há promoção. */
	listPriceCents?: number;
	sizes: SizeState[];
	/** Foto principal, para os alertas. Não vai para o banco. */
	imageUrl?: string;
}

export interface StoreAdapter {
	id: string;
	/** Domínios normalizados (sem "www."). */
	domains: string[];
	/** Marcadores do módulo: dá para afirmar que é a página de um produto. */
	isProductPage(html: string): boolean;
	/** Extrai o snapshot. Lança ParseError dizendo qual dado faltou. */
	parse(html: string): ProductSnapshot;
	/**
	 * Reconhece a plataforma pela página de produto, para lojas cujo domínio não
	 * está em `domains` (opcional). Usado só na prévia do /add; depois, a loja
	 * fica gravada com o módulo.
	 */
	detect?(html: string): boolean;
	/** Detecção própria de loja fechada (opcional). */
	detectClosed?(page: FetchedPage): boolean;
	/** Intervalo com o meu tamanho esgotado, se for diferente do padrão (SOLD_OUT_INTERVAL_MS). */
	soldOutIntervalMs?: number;
}

/** O HTML é de um produto, mas falta ou está estranho algum dado. */
export class ParseError extends Error {
	constructor(
		readonly field: string,
		detail: string,
	) {
		super(`${field}: ${detail}`);
		this.name = 'ParseError';
	}
}
