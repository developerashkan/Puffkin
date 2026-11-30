import { pick } from '../util/math';

const A = ['Bo', 'Pu', 'Zi', 'Mo', 'Lu', 'Ki', 'Wob', 'Fiz', 'Nu', 'Pip', 'Gu', 'Dee', 'Bum', 'Fluf', 'Squi'];
const B = ['bo', 'ffle', 'ble', 'mo', 'nk', 'pi', 'zz', 'loo', 'gle', 'mp', 'dle', 'ppy', 'sh'];
/** Cute generated names; the same creature always gets the same one in a session. */
export const makeName = () => pick(A) + pick(B);
