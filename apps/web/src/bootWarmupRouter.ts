// FILE: bootWarmupRouter.ts
// Purpose: Pre-evaluates pure stateless routing, query, and editor libraries while waiting for the backend handshake.
// Must never import execution-scoped stores or app runtime modules.

import "@tanstack/react-router";
import "@tanstack/react-query";
import "lexical";
