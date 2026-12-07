import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import LegalPolicy from '../../components/LegalPolicy';

// Achado da revisão final (item 9): o texto dizia que o registro de progresso
// "é apagado quando você limpa os dados do navegador" — impreciso. Limpar o
// navegador descarta o IDENTIFICADOR; o documento em si continua no servidor
// até o prazo de 180 dias sem uso (ver models/ReadingProgress.js, índice TTL).
describe('LegalPolicy — texto sobre progresso de leitura', () => {
  it('nao afirma mais que limpar o navegador apaga o registro do servidor', () => {
    render(<LegalPolicy open={true} onClose={() => {}} initialTab="privacy" />);
    const secao = screen.getByText(/Progresso de leitura/i).closest('li')!;
    expect(secao.textContent).not.toMatch(/é apagado quando você limpa os dados do navegador/i);
  });

  it('explica que limpar o navegador so desassocia o identificador, e que o apagamento do servidor e por prazo (180 dias)', () => {
    render(<LegalPolicy open={true} onClose={() => {}} initialTab="privacy" />);
    const secao = screen.getByText(/Progresso de leitura/i).closest('li')!;
    expect(secao.textContent).toMatch(/deixa de ser associado a você quando você limpa os dados do navegador/i);
    expect(secao.textContent).toMatch(/apagado do servidor após 180 dias sem uso/i);
  });
});

// Fase 7, C5: cláusula do Bilhete de Cinema nos Termos de Uso. O texto jurídico
// deve ser revisado pelo cliente; este teste só guarda os pontos combinados.
describe('LegalPolicy — Termos: Bilhete de Cinema', () => {
  const clausula = () => {
    render(<LegalPolicy open={true} onClose={() => {}} initialTab="terms" />);
    return screen.getByText('6. Bilhete de Cinema').closest('section')!.textContent!;
  };

  it('diz que o acesso vale enquanto a obra estiver no catálogo, só obra fechada', () => {
    const t = clausula();
    expect(t).toMatch(/obra fechada/i);
    expect(t).toMatch(/enquanto ela estiver no catálogo/i);
  });

  it('avisa 15 dias antes das licenciadas e diz que Original não sai', () => {
    const t = clausula();
    expect(t).toMatch(/licenciadas/i);
    expect(t).toMatch(/15 dias de antecedência/);
    expect(t).toMatch(/Lorflux Original não saem/);
  });

  it('prevê desistência em 7 dias com estorno e bloqueio automático do acesso', () => {
    const t = clausula();
    expect(t).toMatch(/7 dias corridos/);
    expect(t).toMatch(/estorno/i);
    expect(t).toMatch(/bloqueado automaticamente/);
  });

  it('não sobrou o marcador pendente e a numeração segue (7. Encerramento, 8. Contato)', () => {
    render(<LegalPolicy open={true} onClose={() => {}} initialTab="terms" />);
    expect(screen.getByText('7. Encerramento')).toBeInTheDocument();
    expect(screen.getByText('8. Contato')).toBeInTheDocument();
  });
});
