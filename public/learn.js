// Lenker fra Været til leksjonene i Kunnskap (kurset i meteorologi på den samlede siden, /kunnskap/). De vises bare når
// /api/me sier learn: true, altså for dem som har krysset for Kunnskap i Konto. Andre ville bare fått et nei.
// Leksjonene heter med id-en sin i Kunnskap. Teksten i dem står i databasen der, ikke her.

let can = false;

/** Adressen til en leksjon i Kunnskap, relativt til Været (/vaeret/ på den samlede siden). */
export const lessonHref = (id) => `../kunnskap/#/leksjon/${encodeURIComponent(id)}`;

/** Tar imot svaret fra /api/me og viser lenkene som står i HTML-en (a[data-learn]). */
export function setCanLearn(me) {
  can = me?.learn === true;
  if (typeof document === 'undefined') return;
  for (const a of document.querySelectorAll('a[data-learn]')) {
    a.href = lessonHref(a.dataset.learn);
    a.hidden = !can;
  }
}

/** En lenke til en leksjon, for sider som bygges i skriptet. null når personen ikke har Kunnskap. */
export function learnLink(id, text) {
  if (!can) return null;
  const a = document.createElement('a');
  a.className = 'learn';
  a.href = lessonHref(id);
  a.textContent = text;
  return a;
}
