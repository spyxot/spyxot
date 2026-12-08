import "@fontsource-variable/ibm-plex-sans";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/silkscreen/400.css";
import "@fontsource-variable/unbounded";
import "./tokens.css";
import "./retro.css";

const root = document.documentElement;
const KEY = "spyxot.ds.theme";

function setTheme(t: string) {
  root.dataset.theme = t;
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-set-theme]")) {
    b.setAttribute("aria-pressed", String(b.dataset.setTheme === t));
  }
  try {
    localStorage.setItem(KEY, t);
  } catch {}
}

// Settings saved under the app's old name, shotloop, carry over once.
setTheme(localStorage.getItem(KEY) ?? localStorage.getItem("shotloop.ds.theme") ?? "day");
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-set-theme]")) {
  b.addEventListener("click", () => setTheme(b.dataset.setTheme!));
}

// segmented controls and chips toggle so states can be tried live
for (const seg of document.querySelectorAll(".seg:not([data-theme-seg])")) {
  seg.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest("button");
    if (!btn) return;
    for (const b of seg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === btn));
  });
}
for (const chip of document.querySelectorAll<HTMLButtonElement>("button.chip")) {
  chip.addEventListener("click", () => chip.classList.toggle("is-on"));
}
for (const tb of document.querySelectorAll<HTMLButtonElement>(".toolbar[data-radio] .tbtn")) {
  tb.addEventListener("click", () => {
    for (const o of tb.parentElement!.querySelectorAll(".tbtn")) o.classList.toggle("is-on", o === tb);
  });
}

// copy a token name when its swatch is clicked
for (const sw of document.querySelectorAll<HTMLElement>("[data-token]")) {
  sw.addEventListener("click", () => {
    navigator.clipboard?.writeText(`var(${sw.dataset.token})`);
    const label = sw.querySelector(".sw-name");
    if (!label) return;
    const prev = label.textContent;
    label.textContent = "copied!";
    setTimeout(() => (label.textContent = prev), 900);
  });
}
