const TEAM_NAME_TRANSLATIONS = new Map([
  // Participantes da Copa do Mundo 2026 usados pela football-data.org / WAHA bot
  ['Algeria', 'Argélia'],
  ['Argentina', 'Argentina'],
  ['Australia', 'Austrália'],
  ['Austria', 'Áustria'],
  ['Belgium', 'Bélgica'],
  ['Bosnia and Herzegovina', 'Bósnia e Herzegovina'],
  ['Bosnia-Herzegovina', 'Bósnia e Herzegovina'],
  ['Bosnia & Herzegovina', 'Bósnia e Herzegovina'],
  ['Brazil', 'Brasil'],
  ['Canada', 'Canadá'],
  ['Cape Verde', 'Cabo Verde'],
  ['Cabo Verde', 'Cabo Verde'],
  ['Colombia', 'Colômbia'],
  ['Croatia', 'Croácia'],
  ['Curacao', 'Curaçao'],
  ['Curaçao', 'Curaçao'],
  ['Czech Republic', 'Tchéquia'],
  ['Czechia', 'Tchéquia'],
  ['DR Congo', 'RD Congo'],
  ['Congo DR', 'RD Congo'],
  ['Democratic Republic of the Congo', 'RD Congo'],
  ['D.R. Congo', 'RD Congo'],
  ['Ecuador', 'Equador'],
  ['Egypt', 'Egito'],
  ['England', 'Inglaterra'],
  ['France', 'França'],
  ['Germany', 'Alemanha'],
  ['Ghana', 'Gana'],
  ['Haiti', 'Haiti'],
  ['Iran', 'Irã'],
  ['IR Iran', 'Irã'],
  ['Iraq', 'Iraque'],
  ['Ivory Coast', 'Costa do Marfim'],
  ['Côte d\'Ivoire', 'Costa do Marfim'],
  ['Côte d’Ivoire', 'Costa do Marfim'],
  ['Cote d\'Ivoire', 'Costa do Marfim'],
  ['Japan', 'Japão'],
  ['Jordan', 'Jordânia'],
  ['Mexico', 'México'],
  ['Morocco', 'Marrocos'],
  ['Netherlands', 'Holanda'],
  ['Holland', 'Holanda'],
  ['New Zealand', 'Nova Zelândia'],
  ['Norway', 'Noruega'],
  ['Panama', 'Panamá'],
  ['Paraguay', 'Paraguai'],
  ['Portugal', 'Portugal'],
  ['Qatar', 'Catar'],
  ['Saudi Arabia', 'Arábia Saudita'],
  ['Scotland', 'Escócia'],
  ['Senegal', 'Senegal'],
  ['South Africa', 'África do Sul'],
  ['South Korea', 'Coreia do Sul'],
  ['Korea Republic', 'Coreia do Sul'],
  ['Republic of Korea', 'Coreia do Sul'],
  ['Spain', 'Espanha'],
  ['Sweden', 'Suécia'],
  ['Switzerland', 'Suíça'],
  ['Tunisia', 'Tunísia'],
  ['Turkey', 'Turquia'],
  ['Türkiye', 'Turquia'],
  ['Turkiye', 'Turquia'],
  ['United States', 'Estados Unidos'],
  ['United States of America', 'Estados Unidos'],
  ['USA', 'Estados Unidos'],
  ['Uruguay', 'Uruguai'],
  ['Uzbekistan', 'Uzbequistão'],

  // Extras úteis caso a API retorne nomes de eliminatórias/playoffs ou torneios futuros
  ['Costa Rica', 'Costa Rica'],
  ['Denmark', 'Dinamarca'],
  ['Italy', 'Itália'],
  ['Northern Ireland', 'Irlanda do Norte'],
  ['North Macedonia', 'Macedônia do Norte'],
  ['Poland', 'Polônia'],
  ['Romania', 'Romênia'],
  ['Slovakia', 'Eslováquia'],
  ['Ukraine', 'Ucrânia'],
  ['Wales', 'País de Gales'],
]);

function normalizeKey(value) {
  return String(value || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`]/g, "'")
    .toLowerCase();
}

const NORMALIZED_TRANSLATIONS = new Map(
  Array.from(TEAM_NAME_TRANSLATIONS.entries()).map(([key, value]) => [normalizeKey(key), value])
);

export function translateTeamName(name) {
  const original = String(name || '').trim();
  if (!original) return original;
  return TEAM_NAME_TRANSLATIONS.get(original) || NORMALIZED_TRANSLATIONS.get(normalizeKey(original)) || original;
}

export function translateCompetitionName(name) {
  const original = String(name || '').trim();
  const translations = {
    'FIFA World Cup': 'Copa do Mundo FIFA',
    'World Cup': 'Copa do Mundo'
  };
  return translations[original] || original;
}
