import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LoungePaginationComponent } from './lounge-pagination.component';

describe('LoungePaginationComponent', () => {
  let fixture: ComponentFixture<LoungePaginationComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LoungePaginationComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    fixture = TestBed.createComponent(LoungePaginationComponent);
    fixture.componentRef.setInput('currentPage', 1);
    fixture.componentRef.setInput('totalPages', 1);
    fixture.componentRef.setInput('totalItems', 0);
    fixture.componentRef.setInput('pageSize', 12);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('computes 0-item range and renders contiguous tokens when totalPages <= 5', async () => {
    expect(fixture.componentInstance.rangeStart()).toBe(0);
    expect(fixture.componentInstance.rangeEnd()).toBe(0);
    expect(fixture.componentInstance.paginationTokens()).toEqual([
      { key: 'page-1', kind: 'page', page: 1 },
    ]);

    fixture.componentRef.setInput('totalItems', 42);
    fixture.componentRef.setInput('totalPages', 4);
    fixture.componentRef.setInput('currentPage', 2);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.rangeStart()).toBe(13);
    expect(fixture.componentInstance.rangeEnd()).toBe(24);
    expect(fixture.componentInstance.paginationTokens().map((t) => t.key)).toEqual([
      'page-1',
      'page-2',
      'page-3',
      'page-4',
    ]);
  });

  it.each([
    [2, 8, ['page-1', 'page-2', 'page-3', 'page-4', 'ellipsis-right', 'page-8']],
    [4, 8, ['page-1', 'ellipsis-left', 'page-3', 'page-4', 'page-5', 'ellipsis-right', 'page-8']],
    [7, 8, ['page-1', 'ellipsis-left', 'page-5', 'page-6', 'page-7', 'page-8']],
  ])('windows page %i of %i with distinct ellipsis keys', async (current, total, expectedKeys) => {
    fixture.componentRef.setInput('totalItems', total * 12);
    fixture.componentRef.setInput('totalPages', total);
    fixture.componentRef.setInput('currentPage', current);
    await fixture.whenStable();
    expect(fixture.componentInstance.paginationTokens().map((t) => t.key)).toEqual(expectedKeys);
  });

  it('emits valid page changes and suppresses same-page, out-of-range, or loading emissions', async () => {
    const emitted: number[] = [];
    fixture.componentInstance.pageChange.subscribe((page) => emitted.push(page));
    fixture.componentRef.setInput('totalItems', 120);
    fixture.componentRef.setInput('totalPages', 10);
    fixture.componentRef.setInput('currentPage', 5);
    await fixture.whenStable();

    fixture.componentInstance.selectPage(5);
    fixture.componentInstance.selectPage(0);
    fixture.componentInstance.selectPage(11);
    fixture.componentInstance.selectPage(6);

    fixture.componentRef.setInput('loading', true);
    fixture.componentInstance.selectPage(7);
    expect(emitted).toEqual([6]);
  });
});
