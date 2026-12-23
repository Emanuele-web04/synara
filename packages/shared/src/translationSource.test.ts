import { expect, it } from "vitest";
import { currentTranslations, sourceHash } from "./translationSource";

it("drops changed web and native messages without losing current entries", () => {
  const sources = {
    common: { open: "Open {{name}}", close: "Close" },
    desktop: { quit: "Quit {{app}}", zoom: "Zoom" },
  };
  const hashes = {
    "common:open": sourceHash("Open {{project}}"),
    "common:close": sourceHash("Close"),
    "desktop:quit": sourceHash("Quit"),
    "desktop:zoom": sourceHash("Zoom"),
  };
  expect(
    currentTranslations(
      sources,
      "it",
      {
        common: { open: "Apri {{project}}", close: "Chiudi", removed: "Rimosso" },
        desktop: { quit: "Esci", zoom: "Ingrandisci" },
      },
      hashes,
    ),
  ).toEqual({ common: { close: "Chiudi" }, desktop: { zoom: "Ingrandisci" } });
});

it("checks translated plural categories against the original English form", () => {
  const english = { chat: { items_one: "{{count}} item", items_other: "{{count}} new items" } };
  const hashes = {
    "chat:items_one": sourceHash("{{count}} item"),
    "chat:items_other": sourceHash("{{count}} items"),
  };
  const translation = {
    chat: {
      items_one: "{{count}} элемент",
      items_few: "{{count}} элемента",
      items_many: "{{count}} элементов",
    },
  };
  expect(currentTranslations(english, "ru", translation, hashes)).toEqual({
    chat: { items_one: "{{count}} элемент" },
  });
});
