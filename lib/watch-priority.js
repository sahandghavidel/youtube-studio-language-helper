// Rank source files only. Studio destination matching remains exact.
export const DEFAULT_ORDER = Object.freeze([
  "Persian", "Spanish (United States)", "French", "Portuguese (Brazil)", "Russian",
  "Hindi", "Vietnamese", "Arabic", "Thai", "German (Germany)", "Indonesian",
  "Korean", "Turkish", "Italian", "Japanese", "Bengali", "Tamil", "Hungarian",
  "Telugu", "Polish", "Chinese", "Slovak", "Greek", "Serbian", "Bulgarian",
  "Urdu", "Ukrainian", "Dutch (Netherlands)", "Swahili", "Malayalam", "Croatian",
  "Kazakh", "Finnish", "Swedish", "Czech", "Khmer", "Lithuanian", "Danish",
  "Norwegian", "Slovenian", "Bosnian", "Latvian", "Punjabi", "Estonian",
  "Amharic", "Filipino"
]);

const aliases = new Map([
  ["Farsi", "Persian"], ["Spanish", "Spanish (United States)"],
  ["Portuguese", "Portuguese (Brazil)"], ["German", "German (Germany)"],
  ["Dutch", "Dutch (Netherlands)"], ["Bangla", "Bengali"],
  ["French (France)", "French"], ["Chinese (Simplified)", "Chinese"]
]);

export function priorityName(language) {
  const name = language.replace(/^(.+) - (.+)$/, "$1 ($2)");
  return aliases.get(name) || name;
}

const completionOrder = ["audio", "subtitle", "thumbnail", "metadata"];

export function priorityComparator({ order = DEFAULT_ORDER, audioFirst = false, completeFirst = false }) {
  const ranks = new Map(order.map((name, index) => [name, index]));
  const rank = item => ranks.get(priorityName(item.target.sourceLanguage)) ?? order.length;
  return (a, b) => {
    if (completeFirst) {
      return rank(a) - rank(b)
        || a.target.sourceLanguage.localeCompare(b.target.sourceLanguage)
        || completionOrder.indexOf(a.component) - completionOrder.indexOf(b.component);
    }
    if (audioFirst && (a.component === "audio") !== (b.component === "audio")) {
      return a.component === "audio" ? -1 : 1;
    }
    return rank(a) - rank(b);
  };
}

export function priorityEditor(ui, note) {
  const list = ui["priority-list"];
  const audio = ui["watch-audio-first"];
  const complete = ui["watch-complete-first"];
  const limit = ui["watch-limit-processing"];
  const short = ui["watch-short-cooldown"];
  const original = ui["priority-original"];
  let channel, order = [...DEFAULT_ORDER], extras = [], dragged;

  function flags() {
    return { audioFirst: audio.checked, completeFirst: complete.checked, shortCooldown: short.checked, limitProcessing: limit.checked };
  }
  function save() {
    ui["watch-report"].hidden = true;
    const key = "watchPriority:" + channel;
    chrome.storage.local.set({ [key]: { order, ...flags(), original: original.checked } })
      .catch(error => note("Could not save priority: " + error.message));
  }
  function move(from, to, focus) {
    if (!Number.isInteger(from) || from === to || to < 0 || to >= order.length) return;
    order.splice(to, 0, order.splice(from, 1)[0]);
    draw();
    const row = list.children[to];
    row.scrollIntoView({ block: "nearest" });
    if (focus) row.querySelector(focus)?.focus({ preventScroll: true });
    save();
  }
  function draw() {
    list.hidden = original.checked;
    list.replaceChildren();
    order.forEach((name, i) => {
      const row = document.createElement("li");
      row.draggable = true;
      row.textContent = (i + 1) + ". " + name;
      row.ondragstart = event => {
        dragged = i;
        event.dataTransfer.setData("text/plain", name);
      };
      row.ondragend = () => { dragged = undefined; };
      row.ondragover = event => { if (dragged !== undefined) event.preventDefault(); };
      row.ondrop = event => {
        event.preventDefault();
        move(dragged, i);
        dragged = undefined;
      };
      for (const [step, label, icon] of [[-1, "up", "↑"], [1, "down", "↓"]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = label;
        button.textContent = icon;
        button.disabled = !order[i + step];
        button.setAttribute("aria-label", "Move " + name + " " + label);
        button.onclick = () => move(i, i + step, "." + label);
        row.append(button);
      }
      list.append(row);
    });
  }
  audio.onchange = complete.onchange = short.onchange = limit.onchange = save;
  original.onchange = () => { draw(); save(); };
  ui["priority-reset"].onclick = () => {
    original.checked = false;
    order = [...new Set([...DEFAULT_ORDER, ...extras])];
    draw();
    save();
  };
  return {
    async load(id, languages, current) {
      if (channel !== id) {
        const key = "watchPriority:" + id;
        const saved = (await chrome.storage.local.get(key))[key];
        if (!current()) return;
        channel = id;
        order = saved?.order ?? [...DEFAULT_ORDER];
        audio.checked = saved?.audioFirst ?? true;
        complete.checked = saved?.completeFirst ?? false;
        limit.checked = saved?.limitProcessing ?? false;
        short.checked = saved?.shortCooldown ?? false;
        original.checked = saved?.original ?? false;
      }
      extras = languages.map(priorityName);
      order = [...new Set([...order, ...DEFAULT_ORDER, ...extras])];
      draw();
    },
    settings() {
      return { order: original.checked ? [] : [...order], ...flags() };
    }
  };
}
