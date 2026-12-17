import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
const text = async file =>
  (await readFile(new URL(`../../../${file}`, import.meta.url), "utf8")).replaceAll("\r\n", "\n");

// Limit a check to the named block, so the same guard in a later block cannot satisfy it.
function block(source, start, end) {
  const from = source.indexOf(start);
  assert.ok(from >= 0 && source.indexOf(start, from + 1) < 0, `${start} must occur exactly once`);
  const length = source.slice(from).search(end);
  assert.ok(length >= 0, `End of ${start} was not found`);
  return source.slice(from, from + length);
}
const functionBlock = (source, name) => block(source, `function ${name}(`, /\n\}/);
const registrationBlock = (source, start) => block(source, start, /\n {2}\}?\);/);

test("file and PNG handlers share publication and lifetime policies rather than per-operation quit listeners", async () => {
  for (const file of ["src/electron/annotation-files.ts", "src/electron/annotation-export.ts"]) {
    const source = await text(file);
    assert.match(source, /lifetime\.publish\(options\.gate/);
    assert.match(source, /lifetime\.watch\(controller, \["hide", "minimize", "closed"\]\)/);
    assert.doesNotMatch(source, /before-quit|app\.quit\(/);
  }
});
test("clipboard copies and PNG files are both published through the I/O lifetime", async () => {
  const source = await text("src/electron/annotation-export.ts");
  assert.match(source, /lifetime\.publish\(options\.gate, \(\) => clipboard\.write\(/);
  assert.match(source, /lifetime\.publish\(options\.gate, \(\) => writePngFile\(/);
});
test("native save handlers normalize an omitted extension before strict writers", async () => {
  for (const file of ["src/electron/annotation-files.ts", "src/electron/annotation-export.ts"]) {
    const source = await text(file);
    assert.match(source, /withDefaultExtension\(result\.filePath,/);
  }
});
test("controller push subscriptions are installed before bootstrap reads and win races", async () => {
  const source = await text("src/renderer/components/Controller.tsx");
  const before = (subscription, request) => {
    const subscriptionIndex = source.indexOf(subscription);
    const requestIndex = source.indexOf(request);
    assert.ok(subscriptionIndex >= 0 && requestIndex >= 0 && subscriptionIndex < requestIndex,
      `${subscription} must be installed before ${request}`);
  };
  before("const stopSettings = miniCast.onSettingsUpdated", ".getSettings()");
  before("const stopAnnotation = miniCast.onAnnotationStateUpdated", ".getAnnotationState()");
  before("const stopSaveStatus = miniCast.onSettingsSaveStatus", ".getSettingsSaveStatus()");
  assert.match(source, /!active \|\| settingsPushed/);
  assert.match(source, /!active \|\| annotationPushed/);
  assert.match(source, /!active \|\| saveStatusPushed/);
});
test("text input suppression runs before native fallback tool shortcuts and refreshes registrations", async () => {
  const input = await text("src/electron/input.ts");
  const suppressed = input.indexOf("if (keyboardInputSuppressed) return;");
  const fallback = input.indexOf("if (fallbackToolCombinations.has(combination))");
  assert.ok(suppressed >= 0 && fallback >= 0 && suppressed < fallback);
  const main = await text("src/electron/main.ts");
  assert.match(functionBlock(main, "setControllerTextEditing"),
    /refreshToolShortcuts\(\);[\s\S]*refreshTransientAnnotationShortcuts\(\);/);
  assert.match(main, /function refreshToolShortcuts[\s\S]*controllerTextEditing \|\| shuttingDown/);
});
test("existing text edit sessions stay isolated when the controller loses focus", async () => {
  const main = await text("src/electron/main.ts");
  assert.match(main, /setControllerTextEditing\(value \|\| Boolean\(textEdits\.current\)\)/);
  assert.match(main, /annotation-text-edit-open[\s\S]*showMainWindow\(\);\s*setControllerTextEditing\(true\);/);
  assert.match(main, /mainWindow\?\.on\("blur", \(\) => \{\s*if \(!textEdits\.current\) setControllerTextEditing\(false\);\s*\}\);/);
});
test("text editing locks every annotation document mutation boundary", async () => {
  const main = await text("src/electron/main.ts");
  assert.match(main, /const editingText = controllerTextEditing \|\| Boolean\(textEdits\.current\);/);
  assert.match(main, /canUndo: !quitDialogOpen && !editingText/);
  assert.match(main, /canRedo: !quitDialogOpen && !editingText/);
  assert.match(main, /function setControllerTextEditing[\s\S]*if \(editing\) cancelActiveAnnotationGestures\(\);/);
  assert.match(functionBlock(main, "sendAnnotationCommand"), /displayRebuildInProgress \|\| quitDialogOpen \|\| controllerTextEditing \|\| textEdits\.current/);
  assert.match(registrationBlock(main, '"annotation-gesture-begin"'), /displayRebuildInProgress \|\|\s*controllerTextEditing \|\| textEdits\.current/);
  for (const handler of ["annotation-add-element", "annotation-remove-elements", "annotation-edit-selection"]) {
    assert.match(registrationBlock(main, `"${handler}"`), /controllerTextEditing \|\| textEdits\.current/,
      `${handler} must reject commits while text editing`);
  }
});
test("normal quit treats active text editing and authoring as unsaved work", async () => {
  const main = await text("src/electron/main.ts");
  assert.match(main, /function getUnsavedAnnotationKey\(\)[\s\S]*const documentKey = annotationSaveState\.key/);
  assert.match(main, /const edit = textEdits\.current;/);
  assert.match(main, /const textWorkflow = annotationTool === "text"/);
  assert.match(main, /textDraft \? \[textDraft\.text, textDraft\.fontSize\] : \["active"\]/);
  assert.match(main, /if \(documentKey === null && !edit && !textWorkflow\) return null;/);
  assert.match(main, /edit \? \[edit\.id, edit\.displayId, edit\.revision, edit\.element\.id\] : null/);
  assert.match(main, /const editingText = Boolean\(textEdits\.current\);/);
  assert.match(main, /const authoringText = annotationTool === "text";/);
  assert.match(main, /적용하지 않은 텍스트 수정이 있습니다/);
  assert.match(main, /완료하지 않은 텍스트 입력·배치 작업이 있습니다/);
});
test("text authoring blocks file and PNG operations that would discard local input", async () => {
  const main = await text("src/electron/main.ts");
  for (const registration of ["registerAnnotationFiles({", "registerAnnotationExports({"]) {
    assert.match(registrationBlock(main, registration), /unavailable: \(\) =>[^\n]*annotationTool === "text"/);
  }
});
test("text input locks native and custom controller window controls", async () => {
  const main = await text("src/electron/main.ts");
  assert.match(main, /function blocksControllerWindowActions\(\) \{\s*return annotationTool === "text" \|\| controllerTextEditing \|\| Boolean\(textEdits\.current\);/);
  assert.match(main, /controller\.setClosable\(enabled\);\s*controller\.setMinimizable\(enabled\);/);
  for (const channel of ["minimize-window", "hide-window"]) {
    assert.match(registrationBlock(main, `"${channel}"`), /blocksControllerWindowActions\(\)/,
      `${channel} must preserve text input`);
  }
  assert.match(main, /function setAnnotationTool[\s\S]*annotationTool = tool;\s*refreshControllerWindowActions\(\);/);
});
test("Windows session end is blocked while unsaved work or critical publication state exists", async () => {
  const window = await text("src/electron/window.ts");
  assert.match(window, /mainWindow\.on\("query-session-end", \(event\) => \{[\s\S]*shouldBlockSessionEnd\?\.\(\)[\s\S]*event\.preventDefault\(\);[\s\S]*showMainWindow\(\);[\s\S]*prepareWindowsForQuit\(\);/);
  const main = await text("src/electron/main.ts");
  assert.match(main, /await createWindow\([\s\S]*getUnsavedAnnotationKey\(\) !== null \|\| annotationIo\.busy \|\| displayRebuildInProgress/);
});
test("normal exit uses the coordinator and the tray does not prepare windows before requesting quit", async () => {
  assert.match(await text("src/electron/main.ts"), /quitCoordinator\.beforeQuit\(event\)/);
  const window = await text("src/electron/window.ts");
  assert.match(window, /export function quitApplication\(\) \{\s*app\.quit\(\);\s*\}/);
});
test("viewport invalidation finishes native input before resizing either canvas", async () => {
  const source = await text("src/renderer/components/AnnotationSurface.tsx");
  assert.match(source, /observeAnnotationViewport\(committed, \(\) => \{\s*finishGestureState\(true\);\s*resizeCanvas\(committed\)/);
});

test("quit confirmation suspends board presentation and keeps emergency pass-through available", async () => {
  const { readFile } = await import("node:fs/promises");
  const main = await readFile(new URL("../../../src/electron/main.ts", import.meta.url), "utf8");
  assert.ok(main.includes('tool: quitDialogOpen ? "pass-through" : annotationTool'));
  assert.ok(main.includes('quitDialogOpen && tool !== "pass-through"'));
  assert.ok(main.includes('lifetime.watch(controller, ["hide", "minimize", "closed"])'));
});
