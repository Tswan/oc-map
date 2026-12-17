// Loading screen shown while the first tiles and bus positions arrive (markup in index.html, so it
// is up before any script runs). A little bus drives along an engraved road under rotating notes.

const NOTES = [
  'Surveying the capital…',
  'Waiting for the buses data…',
  'Engraving the Ottawa River…',
  'Counting buses on Rideau Street…',
  'Polishing the Peace Tower…',
  'Clearing snow from the Transitway…',
  'Asking the O-Train for its timetable…',
  'Waiting for the next bus, as one does…',
];

export class Veil {
  private timer = 0;

  constructor(private el: HTMLElement) {
    const note = el.querySelector<HTMLElement>('.veil-note');
    if (!note) return;
    let i = 0;
    this.timer = window.setInterval(() => {
      i = (i + 1) % NOTES.length;
      note.classList.add('swap');
      setTimeout(() => {
        note.textContent = NOTES[i];
        note.classList.remove('swap');
      }, 250);
    }, 1800);
  }

  /** Fade out, then remove. */
  lift() {
    clearInterval(this.timer);
    this.el.classList.add('lifted');
    this.el.setAttribute('aria-busy', 'false');
    setTimeout(() => this.el.remove(), 1200);
  }
}
