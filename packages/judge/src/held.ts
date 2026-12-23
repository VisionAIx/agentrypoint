/**
 * What tells a line of a basket from anything else a basket page shows: the words on its controls
 * and columns, in the languages baskets are often in. The page's own text is matched with these, so
 * every pattern takes time in proportion to what it reads.
 */

/** One line the page shows as held in the basket. */
export interface HeldLine {
  text: string;
  /** How many of it, where the page shows a number. Null when it shows none. */
  quantity: number | null;
}

/** The names of a basket, in the same languages. */
export const BASKET_NAME =
  '(?:cart|basket|bag|trolley|warenkorb|einkaufswagen|panier|carrito|cesta|carrello|winkelwagen|winkelmand(?:je)?|varukorg(?:en)?|kundvagn|koszyk)';

const word = (words: string): string => `(?<!\\p{L})(?:${words})(?!\\p{L})`;

const TOTALS =
  '(?:sub-?\\s?)?totale?|totaal|summe|gesamt|shipping|delivery|postage|discount|tax|vat|versand|livraison|envío|spedizione|verzending';

/** The patterns as they are sent into the page, each matched without regard to case. */
export const HELD_PATTERNS = {
  /** A control that takes a line out: "Remove", "Remove Canvas Tote", "Delete item". */
  removes: `^${word('remove|delete|entfernen|löschen|supprimer|retirer|enlever|eliminar|quitar|borrar|rimuovi|elimina|verwijder(?:en)?|ta bort|fjern|usuń')}`,
  /** A control that puts something in, which nothing already held has: "Add to basket", "Move to bag". */
  adds: `^\\W*(?:add|buy)(?:\\s+now)?$|${word('add|move|ajouter|añadir|agregar|aggiungi|in|toevoegen|lägg')}[^.!?]{0,40}${word(BASKET_NAME)}`,
  /** The name of a field, a label or a column that says how many. */
  quantity: word('qty|quantity|menge|anzahl|quantité|quantite|cantidad|quantità|quantita|aantal|antal|ilość'),
  /** A column of a table of products. */
  column: word(
    'price|total|subtotal|qty|quantity|preis|summe|menge|anzahl|prix|quantité|precio|cantidad|prezzo|quantità|prijs|totaal|aantal|pris|antal|cena|ilość',
  ),
  /** How a row that is part of the sum, and no product, begins. */
  sum: `^(?:${TOTALS})(?!\\p{L})`,
  /** The page saying that the basket is empty. A button that empties it ("Empty basket") does not. */
  empty: `${word(BASKET_NAME)}[^.!?\\n]{0,30}${word('is|ist|est|está|è')}[^.!?\\n]{0,25}${word('empty|leer|vide|vacío|vacía|vuoto|leeg')}|${word('no items|no products|nothing')}[^.!?\\n]{0,20}${word('in|to')}[^.!?\\n]{0,20}${word(BASKET_NAME)}`,
} as const;
