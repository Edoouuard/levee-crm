# Insights Levée

CRM de levée de fonds pour startups, construit sur la base Insights French Tech.

- **Pipeline** : investisseurs par étape (À contacter → Signé), contacts, ticket, probabilité, prochaine action, historique. Import CSV.
- **Investisseurs suggérés** : fonds classés selon le secteur, le stade et le montant, tours comparables, aides non dilutives. Données relues sur insights-french-tech.com (mises à jour chaque lundi).
- **Reporting mensuel** : KPIs (MRR, CA et clients repris de Stripe), runway, faits marquants, besoins. Envoi par email avec lien suivi, lien public révocable.
- **Data room live** : accès par investisseur (lien magique, révocable), documents d'un dossier Google Drive, pages Notion, fichiers importés, métriques Stripe et KPIs. Chaque consultation remonte dans le CRM.

Plusieurs startups peuvent utiliser l'outil : chaque espace n'est visible que par ses membres.

## Accès

- **Essayer sans compte** : un espace lié au navigateur, rattaché ensuite à un compte en un clic.
- **Compte email + mot de passe** (scrypt), sans vérification par email.
- **Lien magique par email**, proposé seulement quand l'envoi d'emails est configuré.
- Sans email configuré, les invitations (associés, investisseurs) et les reportings donnent des liens personnels à copier.

## Architecture

- Pages statiques (`index.html`, `app.html`, `dr.html`, `r.html`, `auth.html`) et `assets/`.
- Une seule fonction Vercel, `api/index.js`, qui sert toutes les routes `/api/*`.
- Stockage : Vercel Blob privé, écritures conditionnelles par ETag (`lib/store.js`).
- Sessions signées (HMAC), liens magiques à usage unique, clés d'intégration chiffrées en AES-256-GCM (`lib/auth.js`).
- Tâche planifiée quotidienne `/api/cron` : resynchronise Drive, Notion et Stripe pour tous les espaces.

## Variables d'environnement

| Variable | Rôle |
|---|---|
| `APP_SECRET` | Signature des sessions et chiffrement des clés. 32 caractères minimum. Ne jamais la changer après la mise en service : les clés Stripe et Notion enregistrées deviendraient illisibles. |
| `BLOB_READ_WRITE_TOKEN` | Créée quand le magasin Blob est relié au projet. |
| `RESEND_API_KEY` | Facultative. Envoi des emails (liens de connexion, invitations, reportings). Sans elle, l'outil marche avec mots de passe et liens à copier. |
| `MAIL_FROM` | Expéditeur, par exemple `Insights Levée <levee@insights-french-tech.com>`. Le domaine doit être vérifié dans Resend. |
| `CRON_SECRET` | Protège `/api/cron`. |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Clé JSON d'un compte de service Google avec l'API Drive activée. Les fondateurs partagent leur dossier avec son adresse. Optionnelle. |
| `APP_URL` | Optionnelle : URL publique utilisée dans les emails. |

Sans `RESEND_API_KEY`, hors production, les liens s'affichent à l'écran au lieu d'être envoyés (mode test).

## Développement

```bash
npm install
INSIGHTS_DIR=../french-tech-intel STORE_DIR=/tmp/levee npm run dev   # http://localhost:3000
npm test                                                             # parcours complet contre le serveur local
```
