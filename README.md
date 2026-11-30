# TechVision AI Agent

Agent automatisé en **Node.js** qui lit l'actualité sur **15 sources** (technologie, sciences, espace), demande à **Google Gemini** de choisir un article et de rédiger une publication en français, crée un **visuel éditorial** (photo + accroche) puis publie le tout sur la page Facebook TechVision.

Tout tourne gratuitement sur **GitHub Actions**, deux fois par jour, sans serveur à gérer.

---

## Sommaire

1. [Fonctionnement](#fonctionnement)
2. [Sources d'information](#sources-dinformation)
3. [Catégories et diversité](#catégories-et-diversité)
4. [Images et visuel éditorial](#images-et-visuel-éditorial)
5. [Structure du projet](#structure-du-projet)
6. [Configuration](#configuration)
7. [Utilisation locale](#utilisation-locale)
8. [Automatisation avec GitHub Actions](#automatisation-avec-github-actions)
9. [Règles éditoriales de l'IA](#règles-éditoriales-de-lia)
10. [Gestion des erreurs](#gestion-des-erreurs)
11. [Sécurité](#sécurité)
12. [Dépannage](#dépannage)
13. [Personnalisation](#personnalisation)

---

## Fonctionnement

| Étape | Action |
|-------|--------|
| 1 | Lecture des flux RSS/Atom de toutes les sources, en parallèle |
| 2 | Filtrage : articles trop anciens (plus de 72 h), déjà publiés ou en double |
| 3 | Mélange équitable des sources, puis exclusion des **deux dernières sources publiées** |
| 4 | Gemini choisit **un seul** article et rédige la publication |
| 5 | Recherche de l'image de l'article (**obligatoire**) |
| 6 | Création du visuel éditorial (photo recadrée + accroche) |
| 7 | Enregistrement dans `publication.md` |
| 8 | Publication sur Facebook, **uniquement si** `FACEBOOK_AUTO_PUBLISH=true` |
| 9 | Mise à jour de `data/history.json` |

```
Flux RSS/Atom ──► Filtrage ──► Gemini ──► Image ──► Visuel ──► Facebook
                     ▲                                            │
                     └────────────── data/history.json ◄──────────┘
```

### Mode brouillon (par défaut)

Si `FACEBOOK_AUTO_PUBLISH` n'est pas égal à `true`, **rien n'est publié** : le texte et l'image restent dans `publication.md` et `publication-image.*` (artefact GitHub Actions). Idéal pour relire avant d'automatiser.

### Publication bloquée

L'agent écrit `PUBLICATION BLOQUÉE` dans `publication.md` et **n'envoie rien** sur Facebook dans ces cas :

- les informations sont trop minces, contradictoires ou non confirmées (décision de Gemini) ;
- **aucune image exploitable** n'a été trouvée pour l'article choisi.

### Format d'une publication

```
Titre accrocheur mais fidèle

Corps de la publication (2 à 4 phrases)

Question aux lecteurs

#Hashtag1 #Hashtag2 #Hashtag3

Source : Nom du site
```

Le nom de la source est ajouté par le programme, jamais par l'IA. Le lien de l'article est conservé dans `publication.md`, mais n'est pas inclus dans le texte Facebook.

---

## Sources d'information

| Source | Domaine | Langue |
|--------|---------|--------|
| BBC Technology | Technologie | Anglais |
| The Verge | Technologie | Anglais |
| TechCrunch | Technologie | Anglais |
| Ars Technica | Technologie | Anglais |
| Wired | Technologie | Anglais |
| Engadget | Technologie | Anglais |
| MIT Technology Review | Technologie | Anglais |
| Numerama | Technologie | Français |
| Korben | Technologie | Français |
| Frandroid | Technologie | Français |
| TechCabal | Technologie (Afrique) | Anglais |
| Neuralink & interfaces cerveau-machine | Neurotechnologies (Google Actualités) | Français |
| NASA Science | Espace, sciences | Anglais |
| Space.com | Espace, astronomie | Anglais |
| European Southern Observatory | Astronomie | Anglais |

Si un site est inaccessible ou change son flux, l'agent l'ignore et continue avec les autres. Il ne s'arrête que si **aucune** source ne répond. Les articles en anglais sont traduits et résumés en français par Gemini.

---

## Catégories et diversité

Chaque article est classé automatiquement par mots-clés :

| Catégorie | Exemples de sujets |
|-----------|--------------------|
| `technologie` | Catégorie par défaut |
| `cybersecurite` | Piratage, ransomware, phishing, failles |
| `sciences` | Découvertes, biologie, climat, Neuralink, neurotechnologies |
| `astronomie` | Galaxies, étoiles, exoplanètes, trous noirs |
| `espace` | NASA, fusées, satellites, missions, station spatiale |

Pour éviter la répétition :

- les **deux dernières sources** publiées sont écartées automatiquement s'il existe d'autres sources ;
- Gemini reçoit les sources et catégories des 5 dernières publications et doit faire **tourner** les catégories ;
- une actualité scientifique est publiée en priorité si elle vient d'une **source officielle** (NASA, ESA, ESO, NOAA, USGS, CERN) ; sinon elle doit être recoupée par une source indépendante, faute de quoi elle est bloquée.

---

## Images et visuel éditorial

### Recherche de l'image

Pour chaque article choisi, l'agent cherche l'image dans cet ordre :

1. l'image principale de la **page de l'article** (`og:image`, en général haute résolution) ;
2. l'image fournie par le **flux RSS** (`media:content`, miniature, pièce jointe ou balise `img`).

**Conditions d'acceptation :** JPEG, PNG ou GIF, entre 5 Ko et 8 Mo. Sans image valable, **rien n'est publié**.

### Visuel éditorial

L'image est transformée avec la bibliothèque **sharp** en un visuel **1200 × 630 px** (JPEG) :

- photo recadrée automatiquement sur la zone la plus intéressante ;
- bandeau « TECHVISION » et pastille de catégorie, avec une **couleur par thème** ;
- **accroche courte** (3 à 6 mots, en capitales) rédigée par Gemini (`visual_headline`) ;
- nom de la source et mention « L'ESSENTIEL ».

Si `sharp` n'est pas disponible, l'agent publie l'image d'origine sans accroche.

---

## Structure du projet

```
techvision-ai-agent/
├── .github/
│   └── workflows/
│       └── agent.yml       # Planification et exécution automatique
├── data/
│   └── history.json        # Articles déjà traités (mis à jour automatiquement)
├── index.js                # Code principal de l'agent
├── package.json
├── .gitignore
└── README.md
```

Le projet n'a **aucune dépendance déclarée** : il utilise les fonctions intégrées de Node.js 22 (`fetch`, `FormData`, `node:fs`). Seule exception, `sharp`, installée à chaque exécution par le workflow (`npm install --no-save sharp`). En local, installez-la avec `npm install sharp`.

---

## Configuration

L'agent se configure par **variables d'environnement**.

| Variable | Obligatoire | Description | Valeur par défaut |
|----------|:-----------:|-------------|-------------------|
| `GEMINI_API_KEY` | Oui | Clé API Google Gemini | — |
| `GEMINI_MODEL` | Non | Modèle principal | `gemini-3.1-flash-lite` |
| `GEMINI_FALLBACK_MODEL` | Non | Modèle de secours | `gemini-3.5-flash-lite` |
| `MAX_ARTICLE_AGE_HOURS` | Non | Âge maximal d'un article, en heures | `72` |
| `FACEBOOK_AUTO_PUBLISH` | Non | `true` pour publier réellement | désactivé |
| `FB_PAGE_ID` | Si publication | Identifiant de la page Facebook | — |
| `FB_PAGE_ACCESS_TOKEN` | Si publication | Jeton d'accès de la page | — |

### Constantes dans `index.js`

| Constante | Valeur | Rôle |
|-----------|--------|------|
| `MAX_NEWS_PER_SOURCE` | 6 | Articles retenus par source |
| `MAX_NEWS_TOTAL` | 84 | Articles envoyés à Gemini |
| `MAX_DESCRIPTION_CHARS` | 350 | Longueur de la description transmise |
| `MIN_IMAGE_BYTES` / `MAX_IMAGE_BYTES` | 5 Ko / 8 Mo | Taille d'image acceptée |
| `HISTORY_LIMIT` | 200 | Articles gardés dans l'historique |
| `FACEBOOK_API_VERSION` | `v27.0` | Version de l'API Graph |

---

## Utilisation locale

```bash
git clone https://github.com/jacquesndjaleb-sys/techvision-ai-agent.git
cd techvision-ai-agent
npm install sharp
```

**Brouillon (Linux, macOS, Termux) :**

```bash
export GEMINI_API_KEY="votre_cle_gemini"
node index.js
```

**Brouillon (Windows PowerShell) :**

```powershell
$env:GEMINI_API_KEY="votre_cle_gemini"
node index.js
```

**Publication réelle :**

```bash
export GEMINI_API_KEY="votre_cle_gemini"
export FACEBOOK_AUTO_PUBLISH="true"
export FB_PAGE_ID="votre_id_de_page"
export FB_PAGE_ACCESS_TOKEN="votre_jeton_de_page"
node index.js
```

> Testez plusieurs fois en mode brouillon avant d'activer la publication.

---

## Automatisation avec GitHub Actions

Le workflow `.github/workflows/agent.yml` s'exécute :

- **deux fois par jour**, à `08:45 UTC` et `16:00 UTC`, soit **09h45 et 17h00 à Kinshasa** (UTC+1) ;
- **manuellement** depuis l'onglet *Actions* → *Run workflow*.

### Secrets à ajouter

**Settings → Secrets and variables → Actions → New repository secret**

| Secret | Contenu |
|--------|---------|
| `GEMINI_API_KEY` | Clé API Gemini |
| `FACEBOOK_AUTO_PUBLISH` | `true` pour publier, sinon brouillon |
| `FB_PAGE_ID` | Identifiant de la page |
| `FB_PAGE_ACCESS_TOKEN` | Jeton d'accès de la page |

### Historique automatique

Après chaque exécution réussie, le workflow enregistre `data/history.json` dans le dépôt (commit automatique). C'est ce qui évite de republier le même article et permet de varier sources et catégories. Il faut donc la permission `contents: write`, déjà déclarée dans le fichier.

> Si votre dépôt impose une protection de branche stricte, autorisez les commits du robot GitHub Actions, sinon l'historique ne pourra pas être sauvegardé.

### Résultats de chaque exécution

- Le **résumé de l'exécution** (onglet *Actions*) affiche le statut, l'image retenue et le texte final.
- L'artefact `publication-techvision` (conservé 7 jours) contient `publication.md` et le visuel.

---

## Règles éditoriales de l'IA

Gemini doit respecter un journalisme prudent :

- utiliser **uniquement** le titre et la description de l'article choisi ;
- ne jamais inventer de date, chiffre, citation, nom ou conséquence ;
- ne pas fusionner plusieurs actualités ;
- respecter le degré de certitude de la source (une accusation n'est pas un fait) ;
- refuser de rédiger si les informations sont insuffisantes ou non confirmées ;
- ne pas choisir les articles des deux dernières sources utilisées lorsqu'une alternative existe ;
- varier les catégories d'une publication à l'autre.

Paramètres : `temperature = 0.35`, sortie JSON imposée par un schéma (champs `blocked`, `article_id`, `title`, `body`, `question`, `hashtags`, `visual_headline`).

---

## Gestion des erreurs

- **Sources RSS** : une source en panne est ignorée.
- **Gemini** : 2 tentatives par modèle (attente de 5 s), puis bascule vers le modèle de secours. Une réponse JSON invalide est aussi retentée.
- **Erreurs définitives** (clé invalide, par exemple) : arrêt immédiat.
- **Image introuvable** : publication bloquée, rien n'est envoyé.
- **Visuel éditorial** : en cas d'échec, l'image d'origine est utilisée.
- **Envoi de l'image à Facebook** : en cas d'échec, la publication part en texte seul.
- **Facebook** : message d'erreur explicite si la configuration est incomplète.
- En cas d'échec, le programme se termine avec le code `1` et l'exécution est marquée comme échouée dans GitHub Actions.
- Si tous les articles récents ont déjà été publiés, l'agent s'arrête **sans erreur**.

---

## Sécurité

- Ne **jamais** écrire de clé ou de jeton dans le code ni dans un commit.
- Utilisez toujours les **secrets GitHub**.
- Limitez le jeton Facebook au strict nécessaire et renouvelez-le s'il est exposé.
- Les images appartiennent à leurs sites d'origine : la source est toujours citée. Gardez le mode brouillon si vous souhaitez vérifier les droits d'usage.

---

## Dépannage

| Message | Cause probable | Solution |
|---------|----------------|----------|
| `La clé GEMINI_API_KEY est absente` | Variable non définie | Ajouter la clé dans l'environnement ou les secrets |
| `Aucune actualité n'a pu être récupérée` | Flux inaccessibles ou réseau coupé | Vérifier la connexion et les URL |
| `Aucune nouvelle actualité à publier` | Tout a déjà été traité | Normal ; réessayer plus tard |
| `Tous les modèles Gemini sont temporairement indisponibles` | Surcharge ou quota | Réessayer, vérifier le quota et les noms de modèles |
| `PUBLICATION BLOQUÉE : aucune image...` | Aucune image exploitable | Normal ; le prochain passage choisira un autre article |
| `Création du visuel éditorial impossible` | `sharp` non installée | `npm install sharp` en local ; automatique dans le workflow |
| `Configuration Facebook incomplète` | `FB_PAGE_ID` ou jeton manquant | Ajouter les deux secrets |
| `Publication Facebook désactivée` | `FACEBOOK_AUTO_PUBLISH` différent de `true` | Mode brouillon normal |
| Le commit de l'historique échoue | Protection de branche ou permissions | Autoriser `github-actions` à pousser |

---

## Personnalisation

- **Ajouter une source** : ajoutez `{ name, url }` dans le tableau `SOURCES` de `index.js`, et son nom dans la liste de la règle « diversité » de `buildPrompt`.
- **Changer l'heure** : modifiez les lignes `cron` dans `agent.yml` (heure UTC).
- **Changer le ton ou le format** : modifiez `buildPrompt` et `buildPost`.
- **Changer les couleurs du visuel** : fonction `getVisualTheme`.
- **Changer les catégories** : fonction `classifyCategory`.
- **Changer d'âge maximal des articles** : variable `MAX_ARTICLE_AGE_HOURS`.
- **Changer de modèle** : `GEMINI_MODEL` et `GEMINI_FALLBACK_MODEL` dans le workflow.

---

## Licence

Projet personnel. Ajoutez un fichier `LICENSE` si vous souhaitez le partager publiquement.
