// Runs before the backend handshake; must never import execution-scoped stores or app runtime modules.

import "react";
import "react-dom/client";
import "zustand";
import { initializeI18n } from "./i18n";

void initializeI18n();
