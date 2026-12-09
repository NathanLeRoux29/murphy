// Point d'entrée de l'appli : la tâche des boutons des notifications d'abord — un lancement sans
// écran (bouton pressé, appli tuée) n'évalue que ce fichier et l'entrée du routeur, jamais les
// écrans — puis le routeur.
import './src/reminders/task';
import 'expo-router/entry';
