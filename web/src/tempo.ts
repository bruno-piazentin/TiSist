// Tempo gasto e tempo de conclusão: leitura do que o usuário digita e exibição.

/**
 * Lê o tempo digitado e devolve minutos: "30", "30 min", "1h", "1h15", "1h 15min", "1:15", "1,5h", "2 horas".
 * Vazio → null; texto que não dá para entender → NaN.
 */
export function lerTempo(texto: string): number | null {
  const t = texto.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return null;
  let m = t.match(/^(\d{1,3}):([0-5]\d)$/);                                   // 1:15
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = t.match(/^(\d{1,3}(?:[.,]\d+)?) ?(?:h|hr|hrs|hora|horas)(?: ?(\d{1,2}) ?(?:m|min|mins|minuto|minutos)?)?$/);   // 1h, 1,5h, 1h15, 1h 15min
  if (m) return Math.round(Number(m[1].replace(',', '.')) * 60) + (m[2] ? Number(m[2]) : 0);
  m = t.match(/^(\d{1,5}) ?(?:m|min|mins|minuto|minutos)?$/);                 // 30, 30 min
  if (m) return Number(m[1]);
  return NaN;
}

/** 75 → "1h 15min"; 30 → "30 min"; 120 → "2h". */
export function mostrarMinutos(min: number | null | undefined): string {
  if (min === null || min === undefined) return '—';
  const h = Math.floor(min / 60), r = Math.round(min % 60);
  if (!h) return `${r} min`;
  return r ? `${h}h ${r}min` : `${h}h`;
}

/** Duração em horas: até 48 h em horas e minutos; acima disso em dias. */
export function mostrarHoras(horas: number | string | null | undefined): string {
  if (horas === null || horas === undefined || horas === '') return '—';
  const h = Number(horas);
  if (h < 48) return mostrarMinutos(Math.round(h * 60));
  return `${(h / 24).toFixed(1).replace('.', ',')} dias`;
}
