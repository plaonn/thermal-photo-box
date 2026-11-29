// Feedback for a job handed to the printer. It shows what was sent, not that paper came out.
import { RECEIPT_MARGINS_MM } from "./receipt-export.js";

const PRINTER_MM_PER_SECOND = 200;
// How far the finished receipt drops from the printer to show its cut edge.
const CUT_LIFT_PX = 16;
const CUT_MS = 150;
const START_DELAY_MS = 300;
// Swallows a second tap on "close" that would otherwise land on the print button behind it.
const AFTER_CLOSE_GUARD_MS = 500;

async function playScene(parts, { width, dpi, paint, actions = [] }) {
  const bits = new Uint8Array(await new Blob(parts).arrayBuffer());
  const proof = { bits, rows: bits.length / (width / 8) };
  const scene = document.createElement("dialog");
  scene.className = "print-scene";
  scene.setAttribute("aria-label", "인쇄 전송");
  scene.innerHTML = `
    <div class="print-scene-body">
      <div class="print-scene-slot" aria-hidden="true"></div>
      <div class="print-scene-window"><div class="print-scene-paper"><canvas></canvas></div></div>
      <p class="print-scene-message" role="status">프린터로 보냈어요. 출력물을 확인하세요.</p>
      <div class="print-scene-actions"></div>
      <button type="button" class="print-scene-close">닫기</button>
    </div>`;
  const paper = scene.querySelector(".print-scene-paper");
  const canvas = paper.querySelector("canvas");
  const message = scene.querySelector(".print-scene-message");
  const close = scene.querySelector(".print-scene-close");
  const bar = scene.querySelector(".print-scene-actions");
  for (const { source, run } of actions) {
    // Copy the page button so its icon and unavailable (aria-disabled) look stay the same.
    const button = source.cloneNode(true);
    button.removeAttribute("id");
    button.disabled = false;
    button.onclick = () => run((text) => (message.textContent = text));
    bar.append(button);
  }
  bar.hidden = !actions.length;
  close.onclick = () => scene.close();
  document.body.append(scene);
  scene.showModal();
  close.focus();
  const imageMm = (width * 25.4) / dpi;
  const { left, right, top, bottom } = RECEIPT_MARGINS_MM;
  const scaled = (mm) => `calc(var(--scene-width) * ${mm / (left + imageMm + right)})`;
  paper.style.padding = [top, right, bottom, left].map(scaled).join(" ");
  paint(canvas, proof, canvas.clientWidth);

  // The head-to-cutter blank (bottom margin) has already passed the head; the end
  // feed brings the top margin and that distance out before the cut.
  const seconds = ((proof.rows * 25.4) / dpi + top) / PRINTER_MM_PER_SECOND;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const delay = reduced ? 0 : START_DELAY_MS;
  const duration = reduced ? 0 : seconds * 1000;
  // The job prints rotated, so the receipt leaves downward, bottom edge first, upright.
  paper.animate([{ transform: "translateY(-100%)" }, { transform: "translateY(0)" }], {
    delay,
    duration,
    easing: "linear",
    fill: "both",
  });
  paper.animate([{ transform: "translateY(0)" }, { transform: `translateY(${CUT_LIFT_PX}px)` }], {
    delay: delay + duration,
    duration: reduced ? 0 : CUT_MS,
    easing: "ease-out",
    fill: "forwards",
  });

  await new Promise((resolve) => scene.addEventListener("close", resolve, { once: true }));
  scene.remove();
}

// Drives one print button through sending, then the sent scene.
export function createPrintFeedback(button, label) {
  let idleText;
  let holding = false;

  function reset() {
    delete button.dataset.feedback;
    if (idleText !== undefined) label.textContent = idleText;
    idleText = undefined;
  }

  return {
    get holding() {
      return holding;
    },
    sending() {
      idleText ??= label.textContent;
      button.dataset.feedback = "sending";
      label.textContent = "보내는 중…";
    },
    reset,
    async sent(parts, options) {
      holding = true;
      reset();
      try {
        await playScene(parts, options);
      } finally {
        setTimeout(() => (holding = false), AFTER_CLOSE_GUARD_MS);
      }
    },
  };
}
