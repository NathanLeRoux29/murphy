// Point d'entrée de l'appli : les tâches d'arrière-plan d'abord — un lancement sans écran (bouton
// pressé, appli tuée ; relève des mails importants et vérification des mises à jour par
// WorkManager) n'évalue que ce fichier et l'entrée du routeur, jamais les écrans — puis le routeur.
import './src/reminders/task';
import './src/mail/task';
import './src/updates/task';
import 'expo-router/entry';
