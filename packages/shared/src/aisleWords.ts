import type { Aisle } from './aisles';

/**
 * The common words of a list of shopping, in French, by aisle, apart by commas: `guessAisle`
 * compares them without case, accents nor simple plural (`ingredientNameKey`), so each is written
 * once, in the singular. A phrase (« lait de coco ») wins over its first word (« lait »).
 */
export const AISLE_WORDS: Readonly<Record<Aisle, string>> = {
  produce: `
    abricot, ail, ananas, aneth, artichaut, asperge, aubergine, avocat, banane, basilic,
    betterave, blette, brocoli, butternut, carotte, cassis, céleri, cerfeuil, cerise,
    champignon, châtaigne, chou, chou-fleur, chou de bruxelles, ciboule, ciboulette,
    citron, jus de citron, zeste de citron, citronnelle, clémentine, coing, concombre,
    coriandre, courge, courgette, cresson, échalote, endive, épinard, estragon, fenouil,
    feuille de laurier, fève, figue, fraise, framboise, fruit, gingembre, grenade,
    groseille, haricot vert, herbe, kaki, kiwi, laitue, légume, lime, litchi, mâche,
    mandarine, mangue, melon, menthe, mirabelle, myrtille, navet, nectarine, oignon,
    orange, jus d orange, oseille, pamplemousse, panais, pastèque, patate douce, pêche,
    persil, petit pois, piment, poire, poireau, poivron, pomme, pomme de terre, potimarron,
    potiron, prune, radis, raisin, roquette, romarin, rhubarbe, salade, sauge, shiitake,
    thym, tomate, tomate cerise, topinambour, citron vert, chou kale, kale,
    pousse d épinard, mesclun, girolle, cèpe, pleurote, gousse d ail
  `,
  butcher: `
    agneau, andouillette, bacon, boeuf, boudin, canard, cervelas, chair à saucisse,
    chipolata, chorizo, côte, côtelette, dinde, entrecôte, escalope, faux-filet, foie,
    gigot, jambon, jarret, lapin, lard, lardon, magret, merguez, mouton, pancetta, pintade,
    porc, poulet, poule, rôti, rosbif, saucisse, saucisson, steak, steak haché, viande,
    viande hachée, veau, volaille, coppa, blanc de dinde, cuisse de poulet, aiguillette,
    paleron, bavette, onglet, filet mignon, travers, joue de boeuf, rillette,
    terrine, knack, saucisse de strasbourg, jambon cru, prosciutto
  `,
  fish: `
    anchois, bar, cabillaud, calamar, colin, coquille saint-jacques, crabe, crevette,
    daurade, dorade, encornet, espadon, gambas, hareng, homard, huître, langoustine, lieu,
    lotte, maquereau, merlu, moule, noix de saint-jacques, saint-jacques, poisson, poulpe,
    sardine, saumon, saumon fumé, seiche, sole, thon, truite, bulot, palourde, surimi,
    églefin, haddock, rouget, turbot
  `,
  dairy: `
    beurre, brie, burrata, camembert, cancoillotte, chèvre, comté, crème, crème fraîche,
    crème liquide, emmental, feta, fromage, fromage blanc, fromage râpé, gorgonzola,
    gruyère, lait, mascarpone, mozzarella, oeuf, jaune d oeuf, blanc d oeuf, parmesan,
    petit-suisse, raclette, reblochon, ricotta, roquefort, skyr, yaourt, yogourt,
    faisselle, mimolette, cheddar, pecorino, beaufort, tomme, morbier, saint-nectaire,
    crème dessert, margarine, lait fermenté, kéfir, pâte feuilletée, pâte brisée,
    pâte sablée, pâte à pizza
  `,
  bakery: `
    baguette, brioche, croissant, pain, pain de mie, pain complet, pain aux céréales,
    pain au chocolat, ficelle, fougasse, focaccia, tortilla, wrap, pita, pain burger,
    pain à hamburger, chapelure, biscotte, galette, crêpe, naan
  `,
  grocery: `
    amande, arachide, avoine, flocon d avoine, biscuit, boulgour, bouillon,
    cube de bouillon, cacao, café, cannelle, câpre, céréale, chocolat, chips, compote,
    concentré de tomate, confiture, coulis de tomate, cornichon, couscous, cumin, curcuma,
    curry, épice, farine, fécule, maïzena, haricot rouge, haricot blanc, pois chiche,
    lentille, huile, huile d olive, ketchup, lait de coco, crème de coco, levure,
    levure boulangère, miel, mayonnaise, moutarde, muscade, noisette, noix, noix de cajou,
    noix de coco, olive, origan, paprika, pâte, spaghetti, tagliatelle, penne,
    fusilli, lasagne, macaroni, nouille, vermicelle, pesto, pignon, pistache, poivre,
    polenta, purée, quinoa, raisin sec, riz, semoule, sel, sauce, sauce soja, sauce tomate,
    sirop, sucre, sucre glace, sucre vanillé, tahini, thé, tisane, tomate pelée, vanille,
    vinaigre, vinaigrette, graine, sésame, gélatine, agar-agar, bicarbonate,
    herbes de provence, piment d espelette, fleur de sel, beurre de cacahuète,
    pâte à tartiner, muesli, galette de riz, maïs, conserve, bocal,
    thon en boîte, sardine en boîte, harissa, tabasco, nuoc-mam, wasabi, fond de veau,
    gnocchi, ravioli, datte, pruneau, abricot sec, cranberry, pâte de curry,
    lait concentré, crème de marron, sel fin, gros sel
  `,
  frozen: `
    surgelé, glace, sorbet, frite, glaçon, poêlée, légumes surgelés, pizza surgelée
  `,
  drinks: `
    bière, boisson, cidre, champagne, eau, eau gazeuse, jus, jus de fruit, jus de pomme,
    limonade, soda, sirop de menthe, vin, vin blanc, vin rouge, rosé, porto, rhum, whisky,
    cognac, calvados, kombucha, lait d amande, lait d avoine, boisson végétale, cola,
    tonic, apéritif
  `,
  hygiene: `
    brosse à dents, coton, coton-tige, déodorant, dentifrice, gel douche, lessive à main,
    mouchoir, papier toilette, pq, rasoir, savon, shampoing, shampooing, après-shampoing,
    serviette hygiénique, tampon, crème solaire, crème hydratante, fil dentaire,
    bain de bouche, couche, lingette, protège-slip, mousse à raser, vernis, démaquillant
  `,
  home: `
    ampoule, aluminium, papier aluminium, film alimentaire, papier cuisson, essuie-tout,
    sopalin, éponge, lessive, adoucissant, liquide vaisselle, produit vaisselle,
    pastille lave-vaisselle, tablette lave-vaisselle, sel régénérant, nettoyant, javel,
    eau de javel, sac poubelle, pile, bougie, allumette, serpillière,
    désodorisant, sac congélation, filtre à café, capsule
  `,
};
