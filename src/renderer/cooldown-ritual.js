// Ritual de início das esperas de 72 h (spec troca de Ajudante, RN-SWAP-07). Script clássico: expõe em globalThis.
(function () {
  const PHRASES = Object.freeze({
    swap: 'Quero trocar meu Ajudante e entendo que ele será avisado',
    uninstall: 'Quero desinstalar o monBlock sem meu Ajudante',
  });

  // Maiúsculas e espaços não contam; acentos contam (a frase precisa ser lida, não adivinhada).
  function normalizePhrase(s) {
    return String(s ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
  }

  function phraseMatches(typed, purpose) {
    const expected = Object.prototype.hasOwnProperty.call(PHRASES, purpose) ? PHRASES[purpose] : null;
    return expected !== null && normalizePhrase(typed) === normalizePhrase(expected);
  }

  globalThis.monblockRitual = Object.freeze({ PHRASES, normalizePhrase, phraseMatches });
})();
