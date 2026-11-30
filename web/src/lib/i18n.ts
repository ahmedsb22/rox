/**
 * Minimal, dependency-free i18n.
 *
 * The dashboard ships English and French out of the box; adding a locale is a
 * matter of extending the dictionary. `t()` falls back to the key (and then to
 * English) so a missing translation never breaks the UI.
 */

export type Locale = "en" | "fr";

type Dict = Record<string, string>;

const EN: Dict = {
  "brand.sub": "Mission control",
  "chip.link": "Link",
  "chip.source": "Source",
  "chip.mode": "Mode",
  "chip.vehicle": "Vehicle",
  "chip.battery": "Battery",
  "controls.title": "Flight controls",
  "controls.arm": "Arm",
  "controls.disarm": "Disarm",
  "controls.takeoff": "Take off",
  "controls.land": "Land",
  "controls.rtl": "Return",
  "controls.hold": "Hold",
  "controls.mission": "Mission",
  "controls.start": "Start mission",
  "controls.pause": "Pause",
  "controls.resume": "Resume",
  "controls.stop": "Stop",
  "map.title": "Map",
  "plan.title": "Mission planner",
  "telemetry.title": "Telemetry",
  "events.title": "Event log",
  "login.title": "Sign in",
  "login.username": "Username",
  "login.password": "Password",
  "login.submit": "Sign in",
  "login.error": "Invalid username or password.",
  "logout": "Sign out",
  "role.viewer": "Viewer",
  "role.operator": "Operator",
  "role.admin": "Administrator",
};

const FR: Dict = {
  "brand.sub": "Contrôle de mission",
  "chip.link": "Liaison",
  "chip.source": "Source",
  "chip.mode": "Mode",
  "chip.vehicle": "Véhicule",
  "chip.battery": "Batterie",
  "controls.title": "Commandes de vol",
  "controls.arm": "Armer",
  "controls.disarm": "Désarmer",
  "controls.takeoff": "Décollage",
  "controls.land": "Atterrir",
  "controls.rtl": "Retour",
  "controls.hold": "Maintien",
  "controls.mission": "Mission",
  "controls.start": "Démarrer la mission",
  "controls.pause": "Pause",
  "controls.resume": "Reprendre",
  "controls.stop": "Arrêter",
  "map.title": "Carte",
  "plan.title": "Planificateur",
  "telemetry.title": "Télémétrie",
  "events.title": "Journal",
  "login.title": "Connexion",
  "login.username": "Identifiant",
  "login.password": "Mot de passe",
  "login.submit": "Se connecter",
  "login.error": "Identifiant ou mot de passe invalide.",
  "logout": "Déconnexion",
  "role.viewer": "Observateur",
  "role.operator": "Opérateur",
  "role.admin": "Administrateur",
};

const DICTS: Record<Locale, Dict> = { en: EN, fr: FR };

export function t(locale: Locale, key: string): string {
  return DICTS[locale]?.[key] ?? EN[key] ?? key;
}

export function roleLabel(locale: Locale, role: string): string {
  return t(locale, `role.${role}`) ?? role;
}