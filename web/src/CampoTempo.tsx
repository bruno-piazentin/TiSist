// Campo "Tempo gasto": aceita "30 min", "1h15", "1:15"... e mostra como foi entendido.
import { lerTempo, mostrarMinutos } from './tempo';

export function CampoTempo({ valor, onChange, id }: { valor: string; onChange: (v: string) => void; id?: string }) {
  const min = lerTempo(valor);
  const invalido = min !== null && (Number.isNaN(min) || min < 1 || min > 14400);
  return (
    <>
      <input id={id} value={valor} onChange={e => onChange(e.target.value)} placeholder="ex.: 30 min, 1h15, 2h" inputMode="text"
             aria-invalid={invalido || undefined} aria-describedby={id ? id + '-dica' : undefined} autoComplete="off" />
      <span id={id ? id + '-dica' : undefined} className={'small ' + (invalido ? 'texto-erro' : 'muted')} style={{ display: 'block', marginTop: 4 }}>
        {min === null ? 'Opcional: quanto tempo de trabalho o serviço levou'
          : invalido ? 'Não entendi: use, por exemplo, 30 min, 1h15 ou 1:15 (até 10 dias)'
          : `= ${mostrarMinutos(min)}`}
      </span>
    </>
  );
}

/** Minutos para enviar ao servidor: null se vazio; undefined se inválido (o formulário deve bloquear). */
export function minutosDoCampo(valor: string): number | null | undefined {
  const m = lerTempo(valor);
  if (m === null) return null;
  return Number.isNaN(m) || m < 1 || m > 14400 ? undefined : m;
}
