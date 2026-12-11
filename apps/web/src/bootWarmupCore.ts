// FILE: bootWarmupCore.ts
// Purpose: Pre-evaluates pure stateless core UI libraries while waiting for the backend handshake.
// Must never import execution-scoped stores or app runtime modules.

import "react";
import "react-dom/client";
import "zustand";
import "./i18n";
