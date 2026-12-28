export type InputAction = 'left' | 'right' | 'jump' | 'slide' | 'pause' | 'mute' | 'confirm';

export interface InputCallbacks {
  onAction(action: InputAction): void;
  onUserGesture(): void;
}

export class InputController {
  private callbacks: InputCallbacks;
  private targetEl: HTMLElement;
  private pointerActive = false;
  private startX = 0;
  private startY = 0;
  private swiped = false;
  private readonly SWIPE_THRESHOLD = 28;

  // Gamepad edge-detection state
  private gpPrev = { left: false, right: false, jump: false, slide: false, pause: false };

  constructor(targetEl: HTMLElement, callbacks: InputCallbacks) {
    this.targetEl = targetEl;
    this.callbacks = callbacks;

    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    targetEl.addEventListener('pointerdown', this.handlePointerDown);
    targetEl.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    this.callbacks.onUserGesture();
    if (e.repeat) return;

    switch (e.code) {
      case 'ArrowLeft':
      case 'KeyA':
        e.preventDefault();
        this.callbacks.onAction('left');
        break;
      case 'ArrowRight':
      case 'KeyD':
        e.preventDefault();
        this.callbacks.onAction('right');
        break;
      case 'ArrowUp':
      case 'KeyW':
        e.preventDefault();
        this.callbacks.onAction('jump');
        break;
      case 'Space':
        e.preventDefault();
        this.callbacks.onAction('confirm');
        this.callbacks.onAction('jump');
        break;
      case 'ArrowDown':
      case 'KeyS':
        e.preventDefault();
        this.callbacks.onAction('slide');
        break;
      case 'Escape':
      case 'KeyP':
        e.preventDefault();
        this.callbacks.onAction('pause');
        break;
      case 'KeyM':
        e.preventDefault();
        this.callbacks.onAction('mute');
        break;
      case 'Enter':
        this.callbacks.onAction('confirm');
        break;
    }
  };

  private handlePointerDown = (e: PointerEvent): void => {
    this.callbacks.onUserGesture();
    this.pointerActive = true;
    this.swiped = false;
    this.startX = e.clientX;
    this.startY = e.clientY;
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (!this.pointerActive || this.swiped) return;
    const dx = e.clientX - this.startX;
    const dy = e.clientY - this.startY;
    const adx = Math.abs(dx);
    const ady = Math.abs(dy);

    if (adx < this.SWIPE_THRESHOLD && ady < this.SWIPE_THRESHOLD) return;

    this.swiped = true;
    if (adx > ady) {
      this.callbacks.onAction(dx > 0 ? 'right' : 'left');
    } else {
      this.callbacks.onAction(dy < 0 ? 'jump' : 'slide');
    }
  };

  private handlePointerUp = (): void => {
    this.pointerActive = false;
    this.swiped = false;
  };

  public pollGamepad(): void {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads[0];
    if (!pad) return;

    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    const left = ax < -0.5 || Boolean(pad.buttons[14]?.pressed);
    const right = ax > 0.5 || Boolean(pad.buttons[15]?.pressed);
    const jump = ay < -0.5 || Boolean(pad.buttons[0]?.pressed) || Boolean(pad.buttons[12]?.pressed);
    const slide = ay > 0.5 || Boolean(pad.buttons[1]?.pressed) || Boolean(pad.buttons[13]?.pressed);
    const pause = Boolean(pad.buttons[9]?.pressed);

    if (left && !this.gpPrev.left) this.callbacks.onAction('left');
    if (right && !this.gpPrev.right) this.callbacks.onAction('right');
    if (jump && !this.gpPrev.jump) this.callbacks.onAction('jump');
    if (slide && !this.gpPrev.slide) this.callbacks.onAction('slide');
    if (pause && !this.gpPrev.pause) this.callbacks.onAction('pause');

    this.gpPrev = { left, right, jump, slide, pause };
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    this.targetEl.removeEventListener('pointerdown', this.handlePointerDown);
    this.targetEl.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
  }
}
