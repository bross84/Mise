import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { guessPackageSize, walmartCartUrl } from './walmart.js'

describe('guessPackageSize', () => {
  it('reads the size from a product title', () => {
    assert.equal(guessPackageSize('Great Value 93% Lean Ground Beef, 1 lb Tray - Walmart.com'), '1 lb')
    assert.equal(guessPackageSize('Barilla Oven-Ready Lasagne Pasta, 9 oz'), '9 oz')
    assert.equal(guessPackageSize('Great Value Large White Eggs, 12 Count'), '12 Count')
  })

  it('prefers the last size over nutrition numbers earlier in the title', () => {
    assert.equal(guessPackageSize('Protein Bars, 20g Protein, 12 Count'), '12 Count')
    assert.equal(guessPackageSize('Great Value 2% Milk, 1 Gallon, 128 fl oz'), '128 fl oz')
  })

  it('is empty when the title has no size', () => {
    assert.equal(guessPackageSize('Fresh Banana, Each Bunch'), '')
    assert.equal(guessPackageSize(undefined), '')
  })
})

describe('walmartCartUrl', () => {
  it('asks for each product’s quantity', () => {
    assert.equal(
      walmartCartUrl([{ itemId: '111', quantity: 2 }, { itemId: '222', quantity: 1 }]),
      'https://affil.walmart.com/cart/addToCart?items=111|2,222|1',
    )
  })

  it('adds up a product listed twice and treats a missing quantity as one', () => {
    assert.equal(
      walmartCartUrl([{ itemId: '111', quantity: 2 }, { itemId: '111', quantity: null }]),
      'https://affil.walmart.com/cart/addToCart?items=111|3',
    )
  })
})
