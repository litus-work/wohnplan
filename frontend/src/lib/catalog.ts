/** Furniture catalog: [name, width, depth, height (m), group, against wall, colour, mount height]. */
export type CatEntry = [string, number, number, number, number, 0 | 1, string, number?];
export const CAT: Record<string, CatEntry> = {
  bed160: ["Bett 160 × 200", 1.66, 2.08, 0.95, 0, 1, "#7d8b99"], bed140: ["Bett 140 × 200", 1.46, 2.08, 0.95, 0, 1, "#7d8b99"],
  bed90: ["Einzelbett 90 × 200", 0.96, 2.06, 0.85, 0, 1, "#b7a68c"], bunk: ["Etagenbett 90 × 200", 0.98, 2.08, 1.6, 0, 1, "#b7a68c"],
  night: ["Nachttisch", 0.45, 0.4, 0.5, 0, 1, "#b08a5e"], ward: ["Kleiderschrank", 1.5, 0.6, 2.2, 0, 1, "#f1efea"],
  slide: ["Schwebetürenschrank", 3.17, 0.65, 2.1, 0, 1, "#85888c"], four: ["Schrank 4-türig, Spiegel", 1.8, 0.55, 2, 0, 1, "#5e3f2d"],
  wardlow: ["Schrank unter Schräge", 1.2, 0.5, 1.4, 0, 1, "#f1efea"], dresser: ["Kommode", 1.2, 0.48, 0.8, 0, 1, "#b08a5e"],
  sofa: ["Sofa", 2.2, 0.92, 0.82, 1, 1, "#5f7468"], corner: ["Ecksofa", 2.5, 1.6, 0.82, 1, 1, "#7d8b99"], arm: ["Sessel", 0.8, 0.82, 0.85, 1, 0, "#c98f4e"],
  coffee: ["Couchtisch", 1, 0.6, 0.42, 1, 0, "#b08a5e"], tv: ["TV mit Lowboard", 1.6, 0.4, 1.25, 1, 1, "#f1efea"], shelf: ["Regal", 0.8, 0.3, 2, 1, 1, "#b08a5e"],
  rug: ["Teppich", 2, 1.4, 0.012, 1, 0, "#c9b9a6"],
  desk: ["Schreibtisch", 1.4, 0.7, 0.74, 2, 1, "#b08a5e"], office: ["Bürostuhl", 0.62, 0.62, 1, 2, 0, "#3c3f44"], table: ["Esstisch", 1.4, 0.8, 0.75, 2, 0, "#b08a5e"],
  round: ["Runder Tisch", 1, 1, 0.75, 2, 0, "#f1efea"], half: ["Halbrunder Wandtisch", 1, 0.5, 0.75, 2, 1, "#b08a5e"], small: ["Schmaler Wandtisch", 1, 0.6, 0.75, 2, 1, "#b08a5e"],
  chair: ["Stuhl", 0.45, 0.5, 0.85, 2, 0, "#b7a68c"],
  kbase: ["Unterschrank", 0.6, 0.6, 0.9, 3, 1, "#f1efea"], ksink: ["Spülenschrank", 0.8, 0.6, 0.9, 3, 1, "#f1efea"], stove: ["Herd", 0.6, 0.6, 0.9, 3, 1, "#d9d9d7"],
  kwall: ["Hängeschrank", 0.6, 0.35, 0.7, 3, 1, "#f1efea", 1.5], fridge: ["Kühlschrank", 0.6, 0.65, 1.85, 3, 1, "#e3e5e6"], wash: ["Waschmaschine", 0.6, 0.6, 0.85, 3, 1, "#f4f4f4"],
  plant: ["Pflanze", 0.45, 0.45, 1.2, 4, 0, "#5f7a4c"], lamp: ["Stehlampe", 0.4, 0.4, 1.6, 4, 0, "#f0e2c4"], shoes: ["Schuhschrank", 0.8, 0.3, 0.9, 4, 1, "#f1efea"],
  box: ["Eigenes Objekt", 1, 0.5, 0.8, 4, 0, "#c9b9a6"],
};
export const GROUPS = ["Schlafen", "Wohnen", "Tische & Stühle", "Küche", "Sonstiges"];
export const COLORS: [string, string][] = [["#f1efea", "Weiß"], ["#b08a5e", "Holz"], ["#c9b9a6", "Beige"], ["#7d8b99", "Graublau"], ["#5f7468", "Grün"], ["#c98f4e", "Ocker"], ["#3c3f44", "Schwarz"]];
export const SLEEPS: Record<string, number> = { bed160: 2, bed140: 2, bed90: 1, bunk: 2 };
export const FIXTURE_NAMES: Record<string, string> = { radiator: "den Heizkörper", bathtub: "die Badewanne", shower: "die Dusche", wc: "das WC", basin: "das Waschbecken", boiler: "den Boiler" };
