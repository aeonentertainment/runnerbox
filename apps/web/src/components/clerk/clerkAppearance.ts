import type { Appearance } from "@clerk/ui";

// runnerbox: Clerk lays every matching level's element classes on top of each other, so the window
// card below is given only to the windows, and the inline sign-in keeps the page's colors and none.

// Scoped to auth flows: UserProfile reuses formButtonPrimary for destructive confirmations. The
// sign-in sits inline on the Connect page, in its colors, with no card around it.
const authFlow = {
  variables: {
    colorBackground: "var(--background)",
    colorForeground: "var(--foreground)",
    colorMuted: "var(--muted)",
    colorMutedForeground: "var(--muted-foreground)",
    colorPrimary: "var(--primary)",
    colorPrimaryForeground: "var(--primary-foreground)",
    colorInput: "var(--background)",
    colorInputForeground: "var(--foreground)",
    colorNeutral: "var(--foreground)",
    colorDanger: "var(--destructive)",
    colorRing: "color-mix(in srgb, var(--ring), transparent 50%)",
    fontFamily: "inherit",
    borderRadius: "var(--radius)",
  },
  elements: {
    formButtonPrimary:
      "border-primary bg-primary bg-none text-primary-foreground shadow-xs shadow-primary/24 hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
    rootBox: "w-full",
    cardBox: "w-full max-w-sm rounded-none border-0 shadow-none",
    card: "gap-6 rounded-none border-0 bg-transparent px-0 py-2 shadow-none",
    header: "items-start text-left",
    headerTitle: "text-base",
    footer: "bg-none bg-transparent px-0",
  },
};

// The account and organization windows, on a glass card over the page.
const windowCard = {
  elements: {
    modalBackdrop: "dialog-backdrop z-50",
    cardBox: "dialog-glass rounded-2xl border",
    card: "border-0 bg-transparent shadow-none",
    footer: "bg-transparent bg-none",
    header: "items-start text-start",
    headerTitle: "text-xl font-semibold",
    headerSubtitle: "text-sm text-muted-foreground",
  },
};

export const clerkAppearance = {
  // t3code.css orders this layer below components and utilities so the element classes below win.
  cssLayerName: "clerk",
  options: { shimmer: false, logoPlacement: "none" },
  variables: {
    borderRadius: "0.5rem",
    // Clerk reuses its primary color for filled buttons and bare links.
    colorPrimary: "var(--update-foreground)",
    colorPrimaryForeground: "var(--card)",
    colorDanger: "var(--error)",
    colorSuccess: "var(--success)",
    colorWarning: "var(--warning)",
    colorNeutral: "var(--contrast-foreground)",
    colorForeground: "var(--contrast-foreground)",
    // Clerk's muted token fills the footer; derive an opaque surface instead of stock dark translucency.
    colorMuted: "color-mix(in srgb, var(--card) 98%, var(--contrast-foreground))",
    colorMutedForeground: "var(--contrast-muted-foreground)",
    colorBackground: "var(--card)",
    colorInputForeground: "var(--contrast-foreground)",
    colorInput: "var(--secondary)",
    colorRing: "var(--ring)",
  },
  elements: {
    buttonArrowIcon: "hidden",
    formFieldErrorText: { color: "var(--error-foreground)" },
    formFieldWarningText: { color: "var(--warning-foreground)" },
    formFieldSuccessText: { color: "var(--success-foreground)" },
    otpCodeFieldErrorText: { color: "var(--error-foreground)" },
    otpCodeFieldSuccessText: { color: "var(--success-foreground)" },
  },
  signIn: authFlow,
  signUp: authFlow,
  userProfile: windowCard,
  organizationProfile: windowCard,
  createOrganization: windowCard,
} satisfies Appearance;
