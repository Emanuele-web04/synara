export function stripMacCuaSymbols(binary, run) {
  run("strip", [binary]);
}
