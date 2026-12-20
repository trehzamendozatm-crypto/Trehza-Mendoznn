# BIOZONE V1.1

Bot Telegram (@biozonetm_bot) + site de bio-links, dans un seul service Render.

## Contenu

- Vérification obligatoire : chaîne + groupe rejoints (bot et connexion au site)
- Site : barre du bas (Accueil, Modèles, Profil), menu en haut (Paramètres, aide, bot, déconnexion)
- 40 modèles : 5 gratuits, 35 premium (50, 80 ou 120 pièces), aperçu de chaque modèle
- Solde de pièces par utilisateur, achat de modèles sur le site ou avec /acheter
- Recharge par Telegram Stars (/recharge) ou crédit par l'administrateur
- Connexion : code Telegram à 6 chiffres (30 s) ou ouverture directe depuis le bot (Mini App)
- Édition complète depuis le site : pseudo, nom, bio, liens, modèle

## Commandes du bot

Utilisateur : /start /creer /nom /bio /lien /liens /supprimer /profil /modeles /modele /acheter /solde /recharge /aide
Admin : /stats /certifier /decertifier /credit pseudo montant /offrir pseudo modele
Outil : /chatid (à envoyer dans le groupe ou la chaîne pour obtenir leur ID)

## Avant de déployer (Telegram)

1. Ajoute le bot comme **administrateur** de la chaîne et du groupe.
2. Chaîne et groupe privés : envoie `/chatid` dans chacun, le bot répond avec l'ID (ex. -1001234567890).
3. Mets ces IDs dans CHANNEL_ID et GROUP_ID, et les liens d'invitation dans CHANNEL_URL et GROUP_URL.

## Déploiement sur Render

1. Mets ces fichiers dans un dépôt GitHub.
2. Render > New > Blueprint > choisis le dépôt (render.yaml crée le service et la base).
3. Renseigne BOT_TOKEN, CHANNEL_ID, GROUP_ID, CHANNEL_URL, GROUP_URL, ADMIN_IDS (ton ID Telegram).
4. Le webhook et le bouton « BIOZONE » du bot se configurent tout seuls. Envoie /start au bot.

Ne partage jamais BOT_TOKEN dans un chat : il reste uniquement dans les variables Render.

## Limites à connaître

- Offre gratuite Render : le service s'endort après 15 min d'inactivité (premier message lent).
- La base gratuite Render expire après 30 jours : prévois de passer à une base payante
  ou d'exporter les données avant l'échéance.
- Les paiements Telegram Stars sont à tester avec un petit montant avant le lancement.
