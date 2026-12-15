// =============================================================================
// What's new, shown in Settings. Add an entry at the top each time you push an
// update: just what changed in that push, in English and French. Settings (and
// the notification Hadrien sends from there) lists the newest entry together
// with every entry from the 7 days before it, so a small push doesn't hide the rest.
// =============================================================================

/** Only this member sees the "send the update notification" button (the Worker checks too). */
export const ADMIN_NAME = "Hadrien";

export const UPDATES = [
  {
    v: 38,
    date: "2026-12-14",
    en: [
      "Trips: hotels and other stays no longer ask about a ticket, and their card has no ticket colour on the edge",
    ],
    fr: [
      "Voyages : les hôtels et autres hébergements ne demandent plus de billet, et leur carte n'a plus de couleur de billet sur le bord",
    ],
  },
  {
    v: 37,
    date: "2026-12-14",
    en: [
      "Trips: every night of a stay now says Night x of n, the first one too, and sits at the bottom of its day. On the morning you leave, the stay shows at the top of the day as Check-out",
    ],
    fr: [
      "Voyages : chaque nuit d'un hébergement indique maintenant Nuit x sur n, la première aussi, et se place en bas de sa journée. Le matin du départ, l'hébergement s'affiche en haut de la journée comme Départ",
    ],
  },
  {
    v: 36,
    date: "2026-12-14",
    en: [
      "Trips: trains now have a From and a To station, shown as From → To at the top of the card, with the title under it",
      "Trips: a stay has a From and a To day. From day 2 to day 6 is the nights of 2, 3, 4 and 5, and the stay shows on each of those days in the plan",
      "Restaurants and stays say Need to book, Booked or No booking needed instead of tickets",
      "Train stations are looked up online as you type (or with Find), and picking the From station puts it on the map",
    ],
    fr: [
      "Voyages : les trains ont maintenant une gare de départ et une gare d'arrivée, affichées Départ → Arrivée en haut de la carte, avec le titre en dessous",
      "Voyages : un hébergement a un jour Du et un jour Au. Du jour 2 au jour 6, ce sont les nuits du 2, 3, 4 et 5, et l'hébergement s'affiche chacun de ces jours dans le plan",
      "Restaurants et hébergements affichent À réserver, Réservé ou Pas besoin de réserver au lieu de billets",
      "Les gares se cherchent en ligne pendant que tu tapes (ou avec Trouver), et choisir la gare de départ la place sur la carte",
    ],
  },
  {
    v: 35,
    date: "2026-12-12",
    en: [
      "The together bar now shows 🌙 after sunset and ☀️ after sunrise where each of you is, instead of only at night-time hours",
    ],
    fr: [
      "La barre « ensemble » affiche maintenant 🌙 après le coucher du soleil et ☀️ après le lever chez chacun de vous, au lieu de seulement la nuit",
    ],
  },
  {
    v: 34,
    date: "2026-12-12",
    en: [
      "Pets: once you've both hidden your pets, you can see where the 3 toys landed in your own garden",
      "Draw & Guess is now just called Guess, so the list of games fits on one line",
      "Pets notifications now say the game's name instead of {game}",
    ],
    fr: [
      "Pets : une fois que vous avez caché vos animaux tous les deux, tu vois où sont tombés les 3 jouets dans ton jardin",
      "Dessine et devine s'appelle maintenant simplement Devine, pour que la liste des jeux tienne sur une ligne",
      "Les notifications de Pets donnent maintenant le nom du jeu au lieu de {game}",
    ],
  },
  {
    v: 33,
    date: "2026-12-09",
    en: [
      "The cats game is now called Pets 🐾. Flip between cats and wiener dogs with the 🐱 / 🐶 switch at the top",
      "Hiding your pets: drag one to move it, or tap it then tap a square like before",
    ],
    fr: [
      "Le jeu des chats s'appelle maintenant Pets 🐾. Passe des chats aux teckels avec l'interrupteur 🐱 / 🐶 en haut",
      "Pour cacher tes animaux : fais-en glisser un pour le déplacer, ou touche-le puis touche une case comme avant",
    ],
  },
  {
    v: 32,
    date: "2026-12-09",
    en: [
      "Cats 🐈 in Games: like Battleship, but with cats. Hide a kitten, a cat, a chonky cat curled in a C, a long cat and a very long cat in your garden, all white with patches in your colour, then take turns finding and petting the other one's cats",
      "Pet a cat and you go again. Pet all five first and you win. Nobody can peek: where your cats hide stays secret until the game is over",
      "Once the game starts, 3 toys get dropped at random in each garden. Find one for another turn, plus: the yarn ball rolls to a cat and pets it, the feather pets the squares around it",
      "Rather have dogs? Switch to 🐕 Wiener dogs at the top: dapple dachshunds with a tummy in your colour, and a tennis ball, a bone and a stuffed animal to find",
      "◐ on the drawing pad and in Draw & Guess switches the background between light and dark (remembered on this phone)",
    ],
    fr: [
      "Chats 🐈 dans Jeux : comme la bataille navale, mais avec des chats. Cache un chaton, un chat, un gros chat en C, un long chat et un très long chat dans ton jardin, tout blancs avec des taches de ta couleur, puis cherchez et caressez les chats de l'autre chacun votre tour",
      "Tu caresses un chat ? Tu rejoues. Le premier qui caresse les cinq gagne. Impossible de tricher : l'endroit où se cachent tes chats reste secret jusqu'à la fin de la partie",
      "Une fois la partie lancée, 3 jouets tombent au hasard dans chaque jardin. Trouves-en un et tu rejoues, et en plus : la pelote roule jusqu'à un chat et le caresse, la plume caresse les cases autour",
      "Tu préfères les chiens ? Passe en 🐕 Teckels en haut : des teckels arlequins avec le ventre de ta couleur, et une balle de tennis, un os et une peluche à trouver",
      "◐ sur le bloc à dessin et dans Dessine et devine passe le fond du clair au sombre (gardé sur ce téléphone)",
    ],
  },
  {
    v: 31,
    date: "2026-12-09",
    en: [
      "Card maker: tap a photo on the card to move it or zoom in (drag, pinch or use the slider). Same on the front of a postcard with ✋ Move / zoom",
      "1930s cards: the big letters can arch, wave, sit flat, climb on a diagonal or overlap, and a place with two words can go on 2 lines",
      "1930s cards: put a photo of the place behind the letters, printed the old way in soft, faded colours",
      "Routes: pick the means of transport (train, bus, tram & metro, ferry), and 📌 pin a journey to keep it at the top until it's over. Each journey shows the stations you get on and off at",
    ],
    fr: [
      "Cartes vintage : touche une photo sur la carte pour la déplacer ou zoomer (glisse, pince ou utilise le curseur). Pareil sur le recto d'une carte postale avec ✋ Déplacer / zoomer",
      "Cartes années 30 : les grosses lettres peuvent faire un arc, une vague, rester droites, monter en diagonale ou se superposer, et un lieu en deux mots peut tenir sur 2 lignes",
      "Cartes années 30 : mets une photo du lieu derrière les lettres, imprimée à l'ancienne avec des couleurs douces et passées",
      "Trajets : choisis le moyen de transport (train, bus, tram et métro, ferry), et 📌 épingle un trajet pour le garder en haut jusqu'à ce qu'il soit fini. Chaque trajet montre les gares où tu montes et descends",
    ],
  },
  {
    v: 30,
    date: "2026-12-08",
    en: [
      "Draw & Guess works offline: draw and send without a connection, it goes out as soon as you're back online. Guessing works offline too",
      "Postcards can be written offline: they wait on your phone (📮 Not posted yet, in Sent) and go in the post once you're back online. Changed your mind? Open it and tap Don't send it",
      "The mailbox is saved on the phone, so it still opens offline (photos need a connection)",
      "Card maker 🎞️ in the drawer: vintage postcards from your photos. 1930s giant letters with a photo inside each one, 1970s photochrome colours, or a 2000s multi-view with the place down the side",
      "Save the card as an image to get it printed (A6, 300 dpi), print it at real size to cut out, or send it as a Duo postcard. Also from ✨ Card maker on the front of a postcard",
      "Routes 🚆: search trains, buses and ferries across Europe (Transitous) and add the journey to a trip's plan, as one entry or one per leg. In each trip and in the drawer",
    ],
    fr: [
      "Dessine et devine marche hors ligne : dessine et envoie sans connexion, ça part dès que tu retrouves le réseau. Deviner marche aussi hors ligne",
      "Les cartes postales peuvent s'écrire hors ligne : elles attendent sur ton téléphone (📮 Pas encore postée, dans Envoyées) et partent à la poste dès que la connexion revient. Changé d'avis ? Ouvre-la et touche Ne pas l'envoyer",
      "La boîte aux lettres est gardée sur le téléphone, elle s'ouvre même hors ligne (les photos ont besoin de la connexion)",
      "Cartes vintage 🎞️ dans le tiroir : des cartes postales rétro avec tes photos. Grosses lettres des années 30 avec une photo dans chacune, couleurs photochrome des années 70, ou multivues des années 2000 avec le lieu sur le côté",
      "Enregistre la carte en image pour la faire imprimer (A6, 300 dpi), imprime-la à taille réelle pour la découper, ou envoie-la comme carte Duo. Aussi depuis ✨ Cartes vintage sur le recto d'une carte",
      "Trajets 🚆 : cherche trains, bus et ferries partout en Europe (Transitous) et ajoute le trajet au plan d'un voyage, en une entrée ou une par étape. Dans chaque voyage et dans le tiroir",
    ],
  },
  {
    v: 29,
    date: "2026-12-08",
    en: [
      "Tic Tac ⏳ in the drawer: countdowns to anything (New Year, the end of the work day, the weekend, a birthday…), down to the second",
      "Give it an end and it counts down to the start, then to the end. Make it repeat every day, Monday to Friday, on chosen weekdays, or every N weeks / months / years, until a date if you like",
      "Trips with dates get a countdown on their own. Hide any countdown just for you, or keep one 🔒 just for you",
    ],
    fr: [
      "Tic Tac ⏳ dans le tiroir : des comptes à rebours pour tout (le Nouvel An, la fin de la journée de travail, le week-end, un anniversaire…), à la seconde près",
      "Donne-lui une fin et il compte jusqu'au début, puis jusqu'à la fin. Fais-le se répéter tous les jours, du lundi au vendredi, certains jours de la semaine, ou toutes les N semaines / mois / années, jusqu'à une date si tu veux",
      "Les voyages avec des dates ont leur compte à rebours tout seuls. Cache n'importe lequel juste pour toi, ou garde-en un 🔒 rien que pour toi",
    ],
  },
  {
    v: 28,
    date: "2026-12-08",
    en: [
      "Sticker ✨ in the drawer: a map of every sticker you've put up together. Add one with + Sticker (tap the map, use 📍 Here or type coordinates) or long-press the map, and set the day it went up",
      "Later, mark each one as still there, damaged, covered or gone. Works offline too: type the coordinates and the pin shows up on the map",
    ],
    fr: [
      "Sticker ✨ dans le tiroir : une carte de tous les stickers que vous avez collés ensemble. Ajoute-en un avec + Sticker (touche la carte, utilise 📍 Ici ou tape des coordonnées) ou reste appuyé sur la carte, et indique le jour où il a été collé",
      "Plus tard, marque chacun comme toujours là, abîmé, recouvert ou disparu. Marche aussi hors ligne : tape les coordonnées et l'épingle apparaît sur la carte",
    ],
  },
  {
    v: 27,
    date: "2026-12-08",
    en: [
      "Drinks 🍻 in the drawer: log what you drink with + Drink (beer, wine or other, with a name, a photo of the label or an Untappd / Vivino link, and 0 to 5 stars) and see how many of each you've each had. Works offline too",
      "Hadrien's Untappd check-ins show up there too, and each new one counts as a beer",
    ],
    fr: [
      "Boissons 🍻 dans le tiroir : note ce que tu bois avec + Boisson (bière, vin ou autre, avec un nom, une photo de l'étiquette ou un lien Untappd / Vivino, et de 0 à 5 étoiles) et vois combien vous en avez bu chacun. Marche aussi hors ligne",
      "Les check-ins Untappd de Hadrien s'y affichent aussi, et chaque nouveau compte comme une bière",
    ],
  },
  {
    v: 26,
    date: "2026-12-08",
    en: [
      "Works offline ✈️: Lists, Trips, Ideas and Pixel open and work with no connection. Your changes are kept on the phone and sent as soon as you're back online",
    ],
    fr: [
      "Marche hors ligne ✈️ : Listes, Voyages, Idées et Pixel s'ouvrent et marchent sans connexion. Tes changements restent sur le téléphone et sont envoyés dès que la connexion revient",
    ],
  },
  {
    v: 25,
    date: "2026-12-06",
    en: [
      "Idea box 💡 in the drawer: drop ideas for later (dates, movies, trips…), heart the ones you like, and pick one at random",
      "New bar under the top bar: both your local times and a countdown to your next visit",
      "Trips: mark each item Need ticket, Got ticket or No ticket needed, and for trains the seat reservation too. The card's right edge turns red, orange or green",
    ],
    fr: [
      "Boîte à idées 💡 dans le tiroir : garde des idées pour plus tard (sorties, films, voyages…), mets un cœur à celles qui te plaisent et tires-en une au hasard",
      "Nouvelle barre sous la barre du haut : vos deux heures locales et un compte à rebours jusqu'à votre prochaine visite",
      "Voyages : indique pour chaque élément Billet à prendre, Billet pris ou Pas besoin de billet, et pour les trains la réservation de place aussi. Le bord droit de la carte devient rouge, orange ou vert",
    ],
  },
  {
    v: 24,
    date: "2026-12-06",
    en: ["Gift boxes 🎁 moved from the top bar to the drawer (swipe up on the tab bar). The handle lights up when a box is waiting for you"],
    fr: ["Les boîtes cadeaux 🎁 passent de la barre du haut au tiroir (glisse vers le haut sur la barre d'onglets). La poignée s'allume quand une boîte t'attend"],
  },
  {
    v: 23,
    date: "2026-12-06",
    en: ["Boops now reach iPhones 👉"],
    fr: ["Les boops arrivent maintenant sur iPhone 👉"],
  },
  {
    v: 22,
    date: "2026-12-06",
    en: [
      "Boop 👉: send a little notification from the top bar",
      "Swipe up on the tab bar for more apps",
      "Draw on a photo before you post it",
      "Any colour you like on the drawing pad 🌈",
      "Draw & Guess: a letter is given away every 3 wrong guesses",
      "Draw & Guess: Hard mode, in Settings, hides how many letters there are",
      "AR photos 📷: hide a note, drawing, GIF, voice note, video or link on a photo, then scan the photo to bring it up",
      "Pixel: turn a photo into pixel art you can paste in WhatsApp as text, and back",
      "Notifications: choose how often you hear about the board, and what time gift boxes ping you",
      "What's new: see the latest updates at the top of Settings",
    ],
    fr: [
      "Boop 👉 : envoie une petite notification depuis la barre du haut",
      "Glisse vers le haut sur la barre d'onglets pour plus d'apps",
      "Dessine sur une photo avant de la publier",
      "N'importe quelle couleur sur la planche à dessin 🌈",
      "Dessine et devine : une lettre est donnée toutes les 3 mauvaises réponses",
      "Dessine et devine : le mode difficile, dans les Réglages, cache le nombre de lettres",
      "Photos AR 📷 : cache une note, un dessin, un GIF, un vocal, une vidéo ou un lien sur une photo, puis scanne la photo pour le faire apparaître",
      "Pixel : transforme une photo en pixel art à coller en texte dans WhatsApp, et inversement",
      "Notifications : choisis à quelle fréquence le tableau te prévient, et à quelle heure les boîtes cadeaux sonnent",
      "Nouveautés : les dernières mises à jour en haut des Réglages",
    ],
  },
];
