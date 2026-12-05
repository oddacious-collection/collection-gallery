# Fields

Fields are your own extra details, such as **Author**, **Weight (g)**, **Mint** or **Find or fall**. You define a field once, and each category picks the fields its items use.

## Making a field

Open **Fields** in the menu, give the field a name and a type, and press **Add field**. The types:

- **Text**: a short line. Tick **Several values** for things like a book's authors.
- **Long text**: paragraphs.
- **Number**: decimals are fine; put the unit in the name, such as "Weight (g)", so numbers sort properly.
- **Date**: a year (1923), a year and month (1923-05) or a full date (1923-05-31). For "c. 1850" or BC dates, use Text.
- **Yes / no**.
- **Choice list**: one of the choices you list, one per line.
- **Link**: a web address.

New fields are **private**.

## Choosing which categories use it

On **Categories**, follow a category's **Fields** link and **Add** the fields it should have; ↑/↓ set their order. A subcategory gets its parents' fields too. If an item is in two categories that both use a field, it still shows that field once.

## Filling them in

On an item's page, the **Fields** card shows every field its categories use. For a several-values field, put one value per box; save to get another empty box. Values are checked when you save, so a number field only takes numbers.

## Public or private

Each field is either **private** (only you, in the admin) or **public**. Public fields appear on the item's public page, are searchable, and (for choice lists and numbers) can be used as filters by visitors.

To make a field public, open it on the **Fields** page. The button tells you how many public items will start showing it, and asks you to confirm. **Make private** hides it again at once.

## Changing a field

- **Rename** at any time.
- **Change the type** only if every value already fits the new type. If some don't, nothing changes and you're shown examples to fix.
- A **choice** that items use can't be removed.
- **Several values** can't be turned off while an item has more than one.

## Retiring and deleting

A field that holds values can't be deleted. **Retire** it instead: it disappears from items and the public site, but every value is kept, and **Bring back** restores it as it was. A field that holds no values can be deleted.

## Values that no longer apply

If an item leaves the category that gave it a field, its value is **kept but hidden**, and never shown publicly. The item's Fields card tells you how many such values it has. Put the item back in that category and the value reappears.

## History and the spreadsheet

Field values are part of each item's history, so restoring an older version restores them too. In the spreadsheet each field is a column named “field:” plus its address name, such as “field:weight-g”. See [Spreadsheet and archive](spreadsheet-and-archive.md).
