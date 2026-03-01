import type { Extracted } from "./openrouter";

export function buildNanoBananaPrompt(ex: Extracted, hint: string): string {
  const h = hint.trim();
  const style = ex.style?.length ? ex.style.join(", ") : "clean, realistic";
  const mood = ex.mood?.length ? ex.mood.join(", ") : "neutral";
  const clothing = ex.clothing?.length ? ex.clothing.join("; ") : "unspecified";
  const textElems = ex.text_elements?.length ? ex.text_elements.join("; ") : "";

  return [
    "Create a new image based on this reference.",
    "",
    "SUBJECT:",
    `- ${ex.subject}`,
    "",
    "CLOTHING:",
    `- ${clothing}`,
    "",
    "SCENE:",
    `- Background: ${ex.background}`,
    `- Lighting: ${ex.lighting}`,
    `- Camera: ${ex.camera}`,
    "",
    "STYLE:",
    `- ${style}`,
    `- Mood: ${mood}`,
    "",
    "COMPOSITION:",
    "- Keep natural proportions and consistent details.",
    "- Sharp focus, high detail, no artifacts.",
    textElems ? "" : "",
    textElems ? "TEXT IN IMAGE:" : "",
    textElems ? `- ${textElems}` : "",
    "",
    h ? "USER HINT:" : "",
    h ? `- ${h}` : "",
    "",
    "AVOID:",
    "- extra limbs, distorted hands, warped faces",
    "- gibberish text, watermark, logo, heavy oversharpening"
  ].filter(Boolean).join("\n");
}
