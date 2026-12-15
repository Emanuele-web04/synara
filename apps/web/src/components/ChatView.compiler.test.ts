import { describeHotPathCompilation } from "../test/hotPathCompiler";

describeHotPathCompilation(import.meta.dirname, [
  { relativePath: "ChatView.tsx", requiredFunction: "ChatView", allowedBailoutReasons: [] },
]);
