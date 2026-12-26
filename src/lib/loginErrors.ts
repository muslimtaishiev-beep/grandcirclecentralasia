/**
 * Ошибка входа человеческим языком. Раньше на экран шёл сырой текст
 * Firebase («Firebase: Error (auth/invalid-credential).») — по нему
 * сотрудник не мог понять, ошибся он в пароле или его заблокировали.
 */
export const loginErrorText = (code: string | undefined, l: string): string => {
  // Русский — для всех, кроме английского интерфейса (в том числе kg).
  const ru = l !== 'en';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return ru ? 'Неверная почта или пароль. Проверьте раскладку и заглавные буквы — телефон мог сам сделать первую букву большой.' : 'Wrong email or password. Check keyboard layout and capital letters.';
    case 'auth/invalid-email':
      return ru ? 'Почта написана с ошибкой.' : 'The email address is not valid.';
    case 'auth/too-many-requests':
      return ru ? 'Слишком много неудачных попыток — вход временно заблокирован. Подождите 10–15 минут или восстановите пароль.' : 'Too many failed attempts. Wait 10–15 minutes or reset your password.';
    case 'auth/user-disabled':
      return ru ? 'Аккаунт отключён. Обратитесь к администратору организации.' : 'This account is disabled. Contact your administrator.';
    case 'auth/network-request-failed':
      return ru ? 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.' : 'Network error. Check your connection.';
    default:
      return '';
  }
};
