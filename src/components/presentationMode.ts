import type { CanvasEngine } from '../canvas/controller';
import type { CRDTStore } from '../store/crdt';
import type { CanvasElement } from '../types/canvas';
import { showAlert } from './studioModal';

export class PresentationMode {
  private engine: CanvasEngine;
  private store: CRDTStore;
  private isPresenting: boolean = false;
  private slides: CanvasElement[] = [];
  private currentSlideIndex: number = 0;
  private presentationBar: HTMLElement | null = null;
  private boundKeyDown = (e: KeyboardEvent) => {
    if (!this.isPresenting) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.exitPresentation();
    } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
      e.preventDefault();
      this.nextSlide();
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      this.prevSlide();
    }
  };

  constructor(engine: CanvasEngine, store: CRDTStore) {
    this.engine = engine;
    this.store = store;
    window.addEventListener('keydown', this.boundKeyDown);
  }

  public destroy(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    if (this.isPresenting) {
      this.exitPresentation();
    }
    this.presentationBar?.remove();
    this.presentationBar = null;
  }

  public isPresentationActive(): boolean {
    return this.isPresenting;
  }

  public async startPresentation(): Promise<void> {
    // Collect frames or top-level shapes as slides
    const all = Array.from(this.store.getAllElements().values()).filter(
      (e) => !e.deleted && e.type !== 'connector'
    );

    // Prefer elements of type 'frame' if any, else sorted by x-coordinate
    const frames = all.filter((e) => e.type === 'frame');
    this.slides = frames.length > 0 ? frames : all.sort((a, b) => a.x - b.x);

    if (this.slides.length === 0) {
      await showAlert({
        title: 'Nothing to Present',
        message: 'No canvas elements or frames found to present! Create some sticky notes or frames first.',
        confirmLabel: 'OK',
        tone: 'info'
      });
      return;
    }

    this.isPresenting = true;
    this.currentSlideIndex = 0;

    // Hide normal UI controls
    document.body.classList.add('presentation-mode-active');
    this.renderPresentationOverlay();
    this.goToSlide(0);
  }

  public exitPresentation(): void {
    this.isPresenting = false;
    document.body.classList.remove('presentation-mode-active');
    if (this.presentationBar) {
      this.presentationBar.remove();
      this.presentationBar = null;
    }
  }

  public nextSlide(): void {
    if (!this.isPresenting || this.slides.length === 0) return;
    this.currentSlideIndex = (this.currentSlideIndex + 1) % this.slides.length;
    this.goToSlide(this.currentSlideIndex);
  }

  public prevSlide(): void {
    if (!this.isPresenting || this.slides.length === 0) return;
    this.currentSlideIndex = (this.currentSlideIndex - 1 + this.slides.length) % this.slides.length;
    this.goToSlide(this.currentSlideIndex);
  }

  private goToSlide(index: number): void {
    const slide = this.slides[index];
    if (!slide) return;

    this.engine.setSelectedId(slide.id);
    this.engine.fitToContent([slide.id]);

    const counter = document.getElementById('presSlideCounter');
    if (counter) {
      counter.textContent = `${index + 1} / ${this.slides.length}`;
    }

    const titleEl = document.getElementById('presSlideTitle');
    if (titleEl) {
      titleEl.textContent = slide.text ? slide.text.slice(0, 45) : `Slide ${index + 1}`;
    }
  }

  private renderPresentationOverlay(): void {
    if (this.presentationBar) this.presentationBar.remove();

    this.presentationBar = document.createElement('div');
    this.presentationBar.id = 'presentationControlBar';
    this.presentationBar.className = 'presentation-control-bar';
    this.presentationBar.setAttribute('role', 'region');
    this.presentationBar.setAttribute('aria-label', 'Presentation Controls');

    this.presentationBar.innerHTML = `
      <div class="pres-bar-left">
        <span class="pres-badge" role="status" aria-live="polite">● Presenting</span>
        <span id="presSlideTitle" class="pres-title">Slide Title</span>
      </div>
      <div class="pres-bar-center">
        <button type="button" id="presBtnPrev" class="pres-btn" title="Previous Slide (← / PageUp)" aria-label="Previous slide">◀</button>
        <span id="presSlideCounter" class="pres-counter" aria-live="polite">1 / ${this.slides.length}</span>
        <button type="button" id="presBtnNext" class="pres-btn" title="Next Slide (→ / PageDown / Space)" aria-label="Next slide">▶</button>
      </div>
      <div class="pres-bar-right">
        <button type="button" id="presBtnNotes" class="pres-btn-notes" title="Toggle Speaker Notes" aria-label="View speaker notes">📝 Notes</button>
        <button type="button" id="presBtnExit" class="pres-btn-exit" title="Exit Presentation (Esc)" aria-label="Exit presentation">✕ Exit</button>
      </div>
    `;

    document.body.appendChild(this.presentationBar);

    document.getElementById('presBtnPrev')?.addEventListener('click', () => this.prevSlide());
    document.getElementById('presBtnNext')?.addEventListener('click', () => this.nextSlide());
    document.getElementById('presBtnExit')?.addEventListener('click', () => this.exitPresentation());
    document.getElementById('presBtnNotes')?.addEventListener('click', () => {
      const cur = this.slides[this.currentSlideIndex];
      void showAlert({
        title: `Speaker Notes — Slide ${this.currentSlideIndex + 1}`,
        message: cur?.text || '(no notes)',
        confirmLabel: 'Close'
      });
    });
  }
}
