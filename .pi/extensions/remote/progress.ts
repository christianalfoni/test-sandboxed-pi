/**
 * Animated spinner widget shown above the editor during remote operations.
 *
 * The native "Working…" indicator is gated on `isStreaming`, so it can't be used
 * from an idle command. A widget redrawn on a timer gives the same live feel.
 */
type WidgetUI = {
  setWidget(
    key: string,
    content: string[] | undefined,
    options?: { placement?: "aboveEditor" | "belowEditor" },
  ): void;
};

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const KEY = "remote-progress";

export interface Progress {
  /** Update the label shown next to the spinner. */
  set(label: string): void;
  /** Stop animating and clear the widget. */
  stop(): void;
}

export function startProgress(ui: WidgetUI, initial: string): Progress {
  let label = initial;
  let frame = 0;
  const draw = () =>
    ui.setWidget(KEY, [`${FRAMES[frame++ % FRAMES.length]} ${label}`], {
      placement: "aboveEditor",
    });

  draw();
  const timer = setInterval(draw, 80);
  timer.unref?.();

  return {
    set(l: string) {
      label = l;
      draw();
    },
    stop() {
      clearInterval(timer);
      ui.setWidget(KEY, undefined, { placement: "aboveEditor" });
    },
  };
}
