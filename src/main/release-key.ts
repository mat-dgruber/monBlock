/**
 * Chave pública Ed25519 das releases do monBlock (ADR-0020).
 * A privada fica só no 1Password do autor (`scripts/release-sign.mjs`). Trocar esta chave = release assinada
 * pela chave antiga que embute a nova. ponytail: uma chave só; lista de chaves se um dia houver rotação frequente.
 */
export const RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAo+JZwoYjWqTjmetteXzsX5nst5RDpCbIQHYLR9QskGc=
-----END PUBLIC KEY-----
`;
