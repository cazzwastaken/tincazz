export const rolePanelLimits = {
  /** Panels one server can have. */
  maxPanels: 10,
  /** Roles on one panel: five rows of five buttons, or one menu of 25 options. */
  maxRoles: 25,
  buttonsPerRow: 5,
  titleMax: 80,
  descriptionMax: 1_000,
  /** A button label (Discord allows 80). */
  labelMax: 80,
  panelDebounceMs: 2_000,
  readyStaggerMs: 1_000,
} as const;
